import Combine
import UIKit

/// Uploads the recordings after the match, so the platform can swap the replay
/// and the highlights for the better ones (#286, #287).
///
/// The files are sent by iOS itself (a background `URLSession`), so it goes on
/// with the phone locked and the app closed. What the app has to do in between,
/// asking for addresses and saying that all is there, happens whenever it is
/// awake: after the match, when opened, when a batch is through and now and then
/// when iOS lets it.
///
/// Every pass begins with what the platform says is missing. Nothing depends on
/// what this phone remembers, so a crash, a restart or a swipe-away at any
/// moment only costs the files that were on their way.
@MainActor
final class RecordingUploader: NSObject, ObservableObject {
    static let shared = RecordingUploader()

    nonisolated static let sessionId = "se.courtside.camera.uploads"
    /// How long a recording that is done stays in the list.
    static let keepsEntryFor: TimeInterval = 7 * 24 * 3600

    /// Bytes on their way of files not through yet, by recording.
    @Published private(set) var sending: [String: Int64] = [:]
    /// The recording being uploaded now.
    @Published private(set) var current: String?

    /// Nothing is uploaded while a match is being filmed: the broadcast needs
    /// the network and the phone needs to stay cool.
    var isFilming = false {
        didSet {
            guard isFilming != oldValue else { return }
            if isFilming { stop() } else { kick() }
        }
    }

    private let store: RecordingStore
    private let api: APIService
    private let reminders: UploadReminders
    private let isSupported: @MainActor () -> Bool
    private let allowsCellular: () -> Bool
    private let configuration: URLSessionConfiguration
    /// How many files iOS is given at once. Enough for a whole match at 10 s a
    /// piece: it is woken only when all it has are done, so fewer would mean a
    /// pause in the upload for every batch.
    private let maxQueued: Int
    private let backoff: [TimeInterval]
    private let inProgress: MatchInProgress

    private lazy var session: URLSession = URLSession(
        configuration: configuration, delegate: self, delegateQueue: .main
    )

    private var runner: Task<Void, Never>?
    private var runAgain = false
    private var retry: Task<Void, Never>?
    private var retryAt = Date.distantFuture
    /// Uploads being taken back. What replaces them waits for it.
    private var stopping: Task<Void, Never>?
    private var failures = 0
    /// How many times the platform has said that something is missing after all.
    private var rejections: [String: Int] = [:]
    private var polls = 0
    /// Files that have arrived, not yet written down. Iphone hands over hundreds
    /// at once after a night's upload, so they are saved together.
    private var arrived: [String: Set<String>] = [:]
    private var saving: Task<Void, Never>?
    /// Bytes sent of each file on its way, by recording and file.
    private var sent: [String: [String: Int64]] = [:]
    private var publishing: Task<Void, Never>?
    private var backgroundEventsDone: (() -> Void)?
    private var observers: Set<AnyCancellable> = []
    /// Recordings that were never ended when this run of the app began. Only
    /// these can be ended here: the recorder takes care of its own.
    private var leftUnfinished: Set<String>

    nonisolated static func backgroundConfiguration() -> URLSessionConfiguration {
        let configuration = URLSessionConfiguration.background(withIdentifier: sessionId)
        configuration.sessionSendsLaunchEvents = true
        // The photographer waits for it: do not save it for the night.
        configuration.isDiscretionary = false
        // As long as an address lasts.
        configuration.timeoutIntervalForResource = 24 * 3600
        configuration.httpMaximumConnectionsPerHost = 4
        configuration.urlCache = nil
        configuration.httpCookieStorage = nil
        return configuration
    }

    init(
        store: RecordingStore? = nil,
        api: APIService = .shared,
        reminders: UploadReminders? = nil,
        isSupported: @escaping @MainActor () -> Bool = { Club.shared.supportsRecordings },
        allowsCellular: @escaping () -> Bool = { RecordingSettings.allowsCellularUpload },
        configuration: URLSessionConfiguration = RecordingUploader.backgroundConfiguration(),
        maxQueued: Int = 800,
        backoff: [TimeInterval] = [5, 15, 60, 300],
        inProgress: MatchInProgress? = nil
    ) {
        self.store = store ?? .shared
        self.api = api
        self.reminders = reminders ?? .shared
        self.isSupported = isSupported
        self.allowsCellular = allowsCellular
        self.configuration = configuration
        self.maxQueued = maxQueued
        self.backoff = backoff
        self.inProgress = inProgress ?? .shared
        leftUnfinished = Set(self.store.recordings.filter { !$0.isFinished }.map(\.id))
        super.init()
    }

    /// Once, when the app starts: pick up what was on its way.
    func start() {
        _ = session
        // A match that has just ended, or a change to one, such as its result.
        store.$recordings
            .map {
                $0.filter(\.isFinished).map {
                    [$0.id, $0.manifest.matchId ?? "", $0.manifest.team, $0.manifest.opponent, $0.manifest.events.last?.id ?? ""]
                }
            }
            .removeDuplicates()
            .dropFirst()
            .receive(on: RunLoop.main)
            .sink { [weak self] _ in self?.kick() }
            .store(in: &observers)
        store.$recordings
            .receive(on: RunLoop.main)
            .sink { [weak self] in self?.reminders.sync($0) }
            .store(in: &observers)
        NotificationCenter.default.publisher(for: .recordingFinished)
            .receive(on: RunLoop.main)
            .sink { [weak self] _ in self?.kick() }
            .store(in: &observers)
        NetworkStatus.shared.$isOnline.combineLatest(NetworkStatus.shared.$isWifi)
            .dropFirst()
            .removeDuplicates { $0 == $1 }
            .filter { $0.0 }
            .receive(on: RunLoop.main)
            .sink { [weak self] _ in self?.uploadNow() }
            .store(in: &observers)
        finishForgotten()
        prune()
        kick()
    }

    /// The phone was unlocked for the first time since it was restarted, and what
    /// is on it can be read.
    func protectedDataAvailable() {
        inProgress.reload()
        for id in store.reload() where store[id]?.isFinished == false { leftUnfinished.insert(id) }
        finishForgotten()
        kick()
    }

    /// End the recordings a crash left open of matches that nobody can go on
    /// with any more, also when the app is only started by iOS. Otherwise a match
    /// would stay on the phone, unmentioned, until somebody opened the app.
    func finishForgotten(now: Date = Date()) {
        finishLeftOver(except: inProgress.mayGoOn(now: now).flatMap(store.recordingId(of:)))
    }

    // MARK: - What the screens ask for

    /// Try at once, without waiting out an earlier error.
    func uploadNow(_ id: String? = nil) {
        failures = 0
        polls = 0
        rejections = [:]
        if let id {
            store.update(id) { recording in
                recording.note {
                    ($0.error, $0.isSomebodyElses) = (nil, nil)
                    ($0.refusals, $0.announceAgainAt, $0.resends, $0.resendAt) = (nil, nil, nil, nil)
                }
                // A recording the platform failed with is sent in again.
                if recording.status?.state == .failed { recording.note { $0.sentManifest = nil; $0.completed = nil } }
            }
        }
        kick()
    }

    /// The setting decides for what is already queued too: it is taken back and
    /// queued again under the new rule.
    func cellularSettingChanged() {
        stop()
        uploadNow()
    }

    /// Filmed for this club and not uploaded: what unpairing would leave behind.
    func notUploaded(for apiUrl: String?) -> [StoredRecording] {
        store.recordings.filter { $0.apiUrl == apiUrl && $0.isWaitingForUpload }
    }

    /// Delete a recording for good, uploaded or not.
    func delete(_ id: String) async throws {
        await cancelUploads(of: id)
        // Write the withdrawal before losing the only reference to the match.
        // It is sent only once the recording folder has actually gone.
        var withdrawal: Withdrawal?
        if let recording = store[id], recording.manifest.mode == .local || recording.upload?.promisedRest == true,
           !recording.isSafeToDelete {
            let item = Withdrawal(recording)
            try SafeFile.write(JSONEncoder().encode(item), to: item.file(in: store.root), flushed: true)
            withdrawal = item
        }
        arrived[id] = nil
        sent[id] = nil
        try store.delete(id)
        reminders.remove(id)
        leftUnfinished.remove(id)
        publish()
        if let withdrawal, isSupported(), withdrawal.apiUrl == api.apiUrl {
            _ = await withdraw(withdrawal)
        }
        kick()
    }

    /// Separate from the film so an offline deletion can free the space now.
    private struct Withdrawal: Codable {
        let id, apiUrl, team, opponent, matchDate: String
        let matchId: String?

        init(_ recording: StoredRecording) {
            let m = recording.manifest
            (id, apiUrl, team, opponent, matchDate) = (recording.id, recording.apiUrl, m.team, m.opponent, m.matchDate)
            matchId = recording.upload?.noticeMatchId ?? m.matchId
        }

        func file(in root: URL) -> URL { root.appendingPathComponent("withdraw-\(id).json") }
    }

    private var withdrawing: Set<String> = []

    private func withdraw(_ item: Withdrawal) async -> Bool {
        guard withdrawing.insert(item.id).inserted else { return true }
        defer { withdrawing.remove(item.id) }
        do {
            try await api.setRecordingOnly(
                false, matchId: item.matchId, team: item.team, opponent: item.opponent,
                recordingId: item.id, matchDate: item.matchDate, to: item.apiUrl
            )
        } catch APIError.serverError(404, _) {
            // No such match remains.
        } catch { return false }
        try? FileManager.default.removeItem(at: item.file(in: store.root))
        return true
    }

    private func retryWithdrawals(for apiUrl: String) async -> Bool {
        let files = (try? FileManager.default.contentsOfDirectory(at: store.root, includingPropertiesForKeys: nil)) ?? []
        for file in files where file.lastPathComponent.hasPrefix("withdraw-") && file.pathExtension == "json" {
            guard let item = try? JSONDecoder().decode(Withdrawal.self, from: Data(contentsOf: file)),
                  item.apiUrl == apiUrl, !FileManager.default.fileExists(atPath: store.folder(item.id).path) else { continue }
            if !(await withdraw(item)) { return false }
        }
        return true
    }

    /// End the recordings a crash left open, except the match the photographer
    /// may still go on with.
    func finishLeftOver(except goesOn: String?) {
        guard !isFilming else { return }
        for id in leftUnfinished where id != goesOn {
            leftUnfinished.remove(id)
            store.finishLeftOver(id)
        }
    }

    /// The photographer goes on with a match: its recording is the recorder's again.
    func goesOn(with id: String) { leftUnfinished.remove(id) }

    // MARK: - The work

    /// Go through what is left to do. One pass at a time.
    func kick() {
        retry?.cancel()
        retry = nil
        guard runner == nil else {
            runAgain = true
            return
        }
        guard !isFilming else { return }
        let background = BackgroundTime("uploads")
        runner = Task {
            repeat {
                runAgain = false
                await pass()
            } while runAgain && !isFilming
            runner = nil
            background.end()
        }
    }

    /// Wait until there is nothing to do right now.
    func settle() async {
        await stopping?.value
        while let runner { await runner.value }
    }

    private enum Step {
        case nothing, uploading, processing, failed
        /// Nothing can be done before this.
        case later(TimeInterval)
    }

    private func pass() async {
        await stopping?.value
        saveArrived()
        store.saveUnsaved()
        guard isSupported(), let apiUrl = api.apiUrl else { return }
        var wait: TimeInterval? = await retryWithdrawals(for: apiUrl) ? nil : backoffTime()
        var isUploading = false
        // Newest first: that is the match people are waiting for.
        for id in store.recordings.filter({ $0.apiUrl == apiUrl && $0.isFinished && ($0.hasFiles || $0.hasNews) }).map(\.id) {
            guard !isFilming else { return }
            guard let recording = store[id], !Self.isSettled(recording) else { continue }
            do {
                switch try await step(recording, mayUpload: !isUploading) {
                case .nothing: break
                case .uploading: isUploading = true
                case .processing:
                    wait = min(wait ?? .infinity, min(300, 10 * pow(2, Double(polls))))
                case .failed:
                    wait = min(wait ?? .infinity, backoffTime())
                case .later(let seconds):
                    wait = min(wait ?? .infinity, max(seconds, 0.01))
                }
                // A change that could not be taken in is sent again, whatever
                // else there is to do.
                if let at = store[id]?.upload?.announceAgainAt { wait = min(wait ?? .infinity, max(0.01, at.timeIntervalSinceNow)) }
            } catch {
                note(error, for: id)
                wait = min(wait ?? .infinity, backoffTime())
                // An answer is about this recording only. Without one there is no
                // point in asking about the next.
                if error is RecordingRefusal { continue }
                if case APIError.decodingError = error { continue }
                break
            }
        }
        if !isUploading { current = nil }
        if let wait, !runAgain { later(wait) }
    }

    /// Nothing more to do until somebody asks.
    private static func isSettled(_ recording: StoredRecording) -> Bool {
        if recording.upload?.isSomebodyElses == true { return true }
        switch recording.status?.state {
        case .deleted: return true
        case .failed:
            return recording.upload?.sentManifest != nil && recording.upload?.completed == true && !recording.hasNews
        default: return false
        }
    }

    private func step(_ recording: StoredRecording, mayUpload: Bool) async throws -> Step {
        do {
            return try await proceed(recording, mayUpload: mayUpload)
        } catch let refusal as RecordingRefusal where refusal.isSomebodyElses {
            // The files are never touched: they may be the only ones there are.
            await cancelUploads(of: recording.id)
            store.update(recording.id) { $0.note { $0.isSomebodyElses = true; $0.error = refusal.errorDescription } }
            return .nothing
        } catch let refusal as RecordingRefusal where refusal.isNotFinal || refusal.isNotWaiting {
            // What the platform knows is not what this phone believed. Once more
            // from the beginning: the manifest for one, the status for the other.
            if refusal.isNotFinal { store.update(recording.id) { $0.note { $0.sentManifest = nil } } }
            guard let now = store[recording.id], rejected(recording.id) < 3 else { throw refusal }
            return try await step(now, mayUpload: mayUpload)
        }
    }

    private func proceed(_ recording: StoredRecording, mayUpload: Bool) async throws -> Step {
        let id = recording.id
        var wereUnderWay = !(await uploads(of: id)).isEmpty
        var status = try await ask(about: recording)
        guard store[id] != nil else { return .nothing }
        // Before the answer is taken down: what storage had taken by then.
        noteLost(recording.uploaded.intersection(status.missing), of: id, status)
        apply(status, to: id)

        for _ in 0..<5 {
            switch status.state {
            case .done, .notNeeded:
                await cancelUploads(of: id)
                // The platform is done with this recording: nothing of it here is
                // needed, whatever the manifest it has says.
                store.deleteFiles(id, everything: true)
                reminders.sync(store.recordings)
                return .nothing
            case .deleted:
                await cancelUploads(of: id)
                return .nothing
            case .failed:
                // Once again when the photographer has asked for it, with the
                // files that may have been cleaned away since.
                guard store[id]?.upload?.completed != true else {
                    await cancelUploads(of: id)
                    return .nothing
                }
            case .processing:
                store.update(id) { $0.note { $0.completed = true } }
                polls += 1
                return .processing
            case .waiting:
                // The platform had it all and has lost some: it is not uploaded after all.
                if !status.missing.isEmpty { store.update(id) { $0.note { $0.completed = nil } } }
            }
            guard status.need != "none" else { return .nothing }
            guard mayUpload, let now = store[id] else { return .nothing }
            if let wait = waitToResend(id) { return .later(wait) }

            // What iOS already has is left to it. The last file wakes us up.
            if !(await uploads(of: id)).isEmpty {
                current = id
                return .uploading
            }
            // They arrived after the platform had answered that it lacks them.
            if wereUnderWay {
                wereUnderWay = false
                status = try await api.recordingStatus(id, at: now.apiUrl)
                apply(status, to: id)
                continue
            }

            let clips = UploadPlan.clipFiles(now.manifest)
            let missing = UploadPlan.order(status.missing, clips: clips)
            var batch = missing
            if now.upload?.clipsCompleted != true, !clips.isEmpty {
                batch = missing.filter(clips.contains)
                if batch.isEmpty {
                    let answer = try await api.complete(.clips, of: id, at: now.apiUrl)
                    if !answer.complete { noteLost(Set(answer.status.missing), of: id, answer.status) }
                    apply(answer.status, to: id)
                    let refused = answer.complete ? [] : answer.status.missing
                    if refused.isEmpty || rejected(id) > 2 {
                        // The highlights are made from the whole match at the latest.
                        store.update(id) { $0.note { $0.clipsCompleted = true } }
                        status = answer.status
                        continue
                    }
                    batch = refused
                }
            }
            if batch.isEmpty {
                let answer = try await api.complete(.all, of: id, at: now.apiUrl)
                if !answer.complete { noteLost(Set(answer.status.missing), of: id, answer.status) }
                apply(answer.status, to: id)
                status = answer.status
                if answer.complete {
                    store.update(id) { $0.note { ($0.completed, $0.error, $0.resends, $0.resendAt) = (true, nil, nil, nil) } }
                    failures = 0
                    if status.state == .waiting {
                        polls += 1
                        return .processing
                    }
                    continue
                }
                if (status.state != .waiting && status.state != .failed) || status.missing.isEmpty { return .failed }
                batch = status.missing
            }
            if let wait = waitToResend(id) { return .later(wait) }
            try await upload(batch, of: now)
            return .uploading
        }
        return .failed
    }

    /// Files that storage has taken and the platform misses all the same. They are
    /// sent again, but not over and over: every round is as much data as the last.
    private func noteLost(_ files: Set<String>, of id: String, _ status: RecordingStatus) {
        guard !files.isEmpty, status.state == .waiting || status.state == .failed, status.need != "none" else { return }
        let times = (store[id]?.upload?.resends ?? 0) + 1
        NSLog("The platform misses \(files.count) files that were uploaded, for the \(times). time")
        store.update(id) {
            $0.note { $0.resends = times; $0.resendAt = Date().addingTimeInterval(UploadPlan.waitBeforeResending(times, backoff)) }
        }
    }

    /// Nil when what is missing may be sent now.
    private func waitToResend(_ id: String) -> TimeInterval? {
        guard let progress = store[id]?.upload, let at = progress.resendAt, at > Date() else { return nil }
        if progress.resends ?? 0 > 2 {
            store.update(id) { $0.note { $0.error = "Klubbens plattform saknar delar av inspelningen. Appen försöker igen." } }
        }
        return at.timeIntervalSinceNow
    }

    /// Tells the platform what the recording holds, or asks how it stands when
    /// it already knows.
    private func ask(about recording: StoredRecording) async throws -> RecordingStatus {
        let id = recording.id
        // With the files gone there is nothing to fit it to: it is as it was sent.
        // Fitted to the files only until the platform has begun on them. After that
        // a file that has gone would make it another recording, which is refused.
        let isFixed = recording.upload?.sentFiles != nil && [.processing, .done, .notNeeded].contains(recording.status?.state)
        let manifest = recording.hasFiles && !isFixed
            ? UploadPlan.final(recording.manifest) { [store] in store.fileSize($0, of: id) } : recording.manifest
        let fingerprint = UploadPlan.fingerprint(manifest)
        let progress = recording.upload
        let isKnown = progress?.sentManifest == fingerprint
        // Told, but not taken in: not yet time to try again, or tried enough.
        let isRefused = progress?.refusedManifest == fingerprint
            && (progress?.announceAgainAt.map { $0 > Date() } ?? (progress?.refusals != nil))
        // Changed back to what the platform has.
        if isKnown, progress?.refusedManifest != nil {
            store.update(id) { $0.note { ($0.refusedManifest, $0.refusals, $0.announceAgainAt) = (nil, nil, nil) } }
        }
        if isKnown || isRefused {
            do {
                return try await api.recordingStatus(id, at: recording.apiUrl)
            } catch let refusal as RecordingRefusal where refusal.status == 404 {
                // The platform has lost it: start over.
            }
        }
        let status = try await api.announce(manifest, to: recording.apiUrl)
        store.update(id) {
            $0.manifest = Self.merge(manifest, into: $0.manifest)
            $0.note {
                guard status.manifestAccepted != false else {
                    let times = ($0.refusedManifest == fingerprint ? $0.refusals ?? 0 : 0) + 1
                    ($0.refusedManifest, $0.refusals) = (fingerprint, times)
                    $0.announceAgainAt = UploadPlan.waitAfterRefusal(times).map { Date().addingTimeInterval($0) }
                    return
                }
                $0.sentManifest = fingerprint
                $0.sentFiles = UploadPlan.filesFingerprint(manifest)
                ($0.refusedManifest, $0.refusals, $0.announceAgainAt) = (nil, nil, nil)
                $0.clipsCompleted = nil
                $0.completed = nil
            }
        }
        return status
    }

    /// Keeps what was changed while the platform was answering, such as a result.
    private static func merge(_ sent: RecordingManifest, into now: RecordingManifest) -> RecordingManifest {
        var merged = now
        merged.final = true
        merged.parts = sent.parts
        merged.endedAt = sent.endedAt
        return merged
    }

    private func apply(_ status: RecordingStatus, to id: String) {
        saveArrived()
        store.update(id) { recording in
            let missing = Set(status.missing)
            recording.status = status
            recording.uploaded = Set(recording.manifest.files.map(\.name)).subtracting(missing)
            if (status.state != .waiting && status.state != .failed) || status.need == "none" { recording.uploaded.formUnion(missing) }
            recording.note { $0.error = nil }
        }
    }

    private func upload(_ files: [String], of recording: StoredRecording) async throws {
        let id = recording.id
        let files = files.filter { store.fileSize($0, of: id) != nil }
        // `UploadPlan.final` has left out what cannot be read, so this is a
        // platform that asks for something it was never told about.
        guard !files.isEmpty else { throw APIError.decodingError }
        current = id
        for start in stride(from: 0, to: min(files.count, maxQueued), by: APIService.maxUploadURLs) {
            let chunk = Array(files[start..<min(start + APIService.maxUploadURLs, files.count, maxQueued)])
            let addresses = try await api.uploadURLs(for: chunk, of: id, at: recording.apiUrl)
            // Filming may have begun, or the recording been deleted, meanwhile.
            guard !isFilming, store[id] != nil else { return }
            for file in chunk {
                guard let url = addresses.urls[file] else { throw APIError.decodingError }
                var request = URLRequest(url: url)
                request.httpMethod = "PUT"
                request.setValue(addresses.contentType, forHTTPHeaderField: "Content-Type")
                request.allowsCellularAccess = allowsCellular()
                let task = session.uploadTask(with: request, fromFile: store.url(file, of: id))
                task.taskDescription = "\(id)|\(file)"
                task.resume()
            }
        }
    }

    /// Take back everything that is queued. It is queued again later.
    private func stop() {
        retry?.cancel()
        retry = nil
        stopping = Task { for task in await session.allTasks { task.cancel() } }
        sent = [:]
        publish()
    }

    private func uploads(of id: String) async -> [URLSessionTask] {
        await session.allTasks.filter {
            Self.target($0)?.id == id && ($0.state == .running || $0.state == .suspended)
        }
    }

    private func cancelUploads(of id: String) async {
        for task in await uploads(of: id) { task.cancel() }
    }

    private func rejected(_ id: String) -> Int {
        rejections[id, default: 0] += 1
        return rejections[id]!
    }

    private func note(_ error: Error, for id: String) {
        let message: String?
        switch error {
        case let refusal as RecordingRefusal:
            message = refusal.errorDescription
        case is URLError, APIError.notPaired, APIError.otherClub:
            message = nil
        default:
            message = error.localizedDescription
        }
        store.update(id) { $0.note { $0.error = message } }
    }

    private func backoffTime() -> TimeInterval {
        defer { failures += 1 }
        return backoff[min(failures, backoff.count - 1)]
    }

    /// Another pass then, unless one is already coming sooner: waiting for the
    /// platform to finish one recording must not hold up the next.
    private func later(_ seconds: TimeInterval) {
        let at = Date().addingTimeInterval(seconds)
        guard retry == nil || at < retryAt else { return }
        retryAt = at
        retry?.cancel()
        retry = Task { [weak self] in
            try? await Task.sleep(for: .seconds(seconds))
            guard !Task.isCancelled else { return }
            self?.retry = nil
            self?.kick()
        }
    }

    /// Entries that are done are dropped after a week.
    private func prune(now: Date = Date()) {
        for recording in store.recordings {
            // What was left behind stays until the photographer says otherwise.
            guard !store.hasPieces(recording.id), let at = recording.upload?.filesDeletedAt, now.timeIntervalSince(at) > Self.keepsEntryFor else { continue }
            try? store.delete(recording.id)
        }
    }

    private static func target(_ task: URLSessionTask) -> (id: String, file: String)? {
        guard let parts = task.taskDescription?.split(separator: "|", maxSplits: 1), parts.count == 2 else { return nil }
        return (String(parts[0]), String(parts[1]))
    }

    // MARK: - Progress

    /// Bytes of a recording that have reached the platform, with what is on its way.
    func sentBytes(_ recording: StoredRecording) -> Int64 {
        min(Int64(recording.uploadedBytes) + (sending[recording.id] ?? 0), Int64(recording.manifest.totalBytes))
    }

    private func saveArrived() {
        saving?.cancel()
        saving = nil
        for (id, files) in arrived { store.update(id) { $0.uploaded.formUnion(files) } }
        arrived = [:]
        publish()
    }

    private func saveArrivedSoon() {
        guard saving == nil else { return }
        saving = Task { [weak self] in
            try? await Task.sleep(for: .seconds(0.5))
            guard !Task.isCancelled else { return }
            self?.saveArrived()
        }
    }

    private func publish() {
        let totals = sent.mapValues { $0.values.reduce(0, +) }.filter { $0.value > 0 }
        if totals != sending { sending = totals }
    }

    private func publishSoon() {
        guard publishing == nil else { return }
        publishing = Task { [weak self] in
            try? await Task.sleep(for: .seconds(0.5))
            self?.publishing = nil
            self?.publish()
        }
    }

    // MARK: - Woken by iOS

    /// The app was started or woken because uploads are done. `done` must be
    /// called when everything has been taken care of.
    func handleBackgroundEvents(_ done: @escaping () -> Void) {
        backgroundEventsDone = done
        _ = session
    }

    private func finished(_ task: URLSessionTask, _ error: Error?) async {
        guard let (id, file) = Self.target(task) else { return }
        sent[id]?[file] = nil
        let status = (task.response as? HTTPURLResponse)?.statusCode
        if error == nil, let status, (200...299).contains(status) {
            failures = 0
            polls = 0
            arrived[id, default: []].insert(file)
            saveArrivedSoon()
        } else if (error as? URLError)?.code == .cancelled {
            // Taken back by us, or the app was swiped away.
            return
        } else {
            NSLog("Upload of \(file) failed: \(error?.localizedDescription ?? "status \(status ?? 0)")")
            // An address that no longer works: the others from the same time do
            // not either. New ones are fetched in the next pass.
            if let status, (400...499).contains(status) { await cancelUploads(of: id) }
            if await uploads(of: id).isEmpty { later(backoffTime()) }
            return
        }
        if await uploads(of: id).isEmpty { kick() }
    }
}

extension RecordingUploader: URLSessionDataDelegate {
    nonisolated func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        MainActor.assumeIsolated { _ = Task { await finished(task, error) } }
    }

    nonisolated func urlSession(
        _ session: URLSession, task: URLSessionTask, didSendBodyData bytesSent: Int64,
        totalBytesSent: Int64, totalBytesExpectedToSend: Int64
    ) {
        MainActor.assumeIsolated {
            guard let (id, file) = Self.target(task) else { return }
            sent[id, default: [:]][file] = totalBytesSent
            publishSoon()
        }
    }

    nonisolated func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        MainActor.assumeIsolated {
            guard let done = backgroundEventsDone else { return }
            backgroundEventsDone = nil
            // iOS gives about half a minute. The pass queues the next batch, or
            // says that everything is there.
            var isDone = false
            let finish = {
                if !isDone { done() }
                isDone = true
            }
            Task {
                saveArrived()
                kick()
                await settle()
                finish()
            }
            Task {
                try? await Task.sleep(for: .seconds(20))
                finish()
            }
        }
    }
}
