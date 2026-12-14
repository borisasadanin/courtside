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
        backoff: [TimeInterval] = [5, 15, 60, 300]
    ) {
        self.store = store ?? .shared
        self.api = api
        self.reminders = reminders ?? .shared
        self.isSupported = isSupported
        self.allowsCellular = allowsCellular
        self.configuration = configuration
        self.maxQueued = maxQueued
        self.backoff = backoff
        leftUnfinished = Set(self.store.recordings.filter { !$0.isFinished }.map(\.id))
        super.init()
    }

    /// Once, when the app starts: pick up what was on its way.
    func start() {
        _ = session
        // A match that has just ended, or a change to one, such as its result.
        store.$recordings
            .map { $0.filter(\.isFinished).map { [$0.id, $0.manifest.matchId ?? "", "\($0.manifest.events.count)"] } }
            .removeDuplicates()
            .dropFirst()
            .receive(on: RunLoop.main)
            .sink { [weak self] _ in self?.kick() }
            .store(in: &observers)
        store.$recordings
            .receive(on: RunLoop.main)
            .sink { [weak self] in self?.reminders.sync($0) }
            .store(in: &observers)
        NetworkStatus.shared.$isOnline.combineLatest(NetworkStatus.shared.$isWifi)
            .dropFirst()
            .removeDuplicates { $0 == $1 }
            .filter { $0.0 }
            .receive(on: RunLoop.main)
            .sink { [weak self] _ in self?.uploadNow() }
            .store(in: &observers)
        prune()
        kick()
    }

    // MARK: - What the screens ask for

    /// Try at once, without waiting out an earlier error.
    func uploadNow(_ id: String? = nil) {
        failures = 0
        polls = 0
        rejections = [:]
        if let id {
            store.update(id) { recording in
                recording.note { $0.error = nil; $0.isSomebodyElses = nil }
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
        let recording = store[id]
        await cancelUploads(of: id)
        arrived[id] = nil
        sent[id] = nil
        try store.delete(id)
        reminders.remove(id)
        leftUnfinished.remove(id)
        publish()
        // The viewers were told that the match is coming. Now it is not.
        if let recording, recording.manifest.mode == .local, !recording.isSafeToDelete, isSupported() {
            let m = recording.manifest
            _ = try? await api.setRecordingOnly(
                false, matchId: m.matchId, team: m.team, opponent: m.opponent, to: recording.apiUrl
            )
        }
        kick()
    }

    /// End the recordings a crash left open, except the match the photographer
    /// may still go on with.
    func finishLeftOver(except goesOn: String?) {
        for id in leftUnfinished where id != goesOn {
            leftUnfinished.remove(id)
            store.update(id) { recording in
                guard !recording.isFinished else { return }
                recording.manifest = UploadPlan.final(recording.manifest) { [store] in Self.size($0, of: id, in: store) }
                recording.isFinished = true
            }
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
        let background = UIApplication.shared.beginBackgroundTask(withName: "uploads")
        runner = Task {
            repeat {
                runAgain = false
                await pass()
            } while runAgain && !isFilming
            runner = nil
            if background != .invalid { UIApplication.shared.endBackgroundTask(background) }
        }
    }

    /// Wait until there is nothing to do right now.
    func settle() async {
        await stopping?.value
        while let runner { await runner.value }
    }

    private enum Step { case nothing, uploading, processing, failed }

    private func pass() async {
        await stopping?.value
        saveArrived()
        guard isSupported(), let apiUrl = api.apiUrl else { return }
        var wait: TimeInterval?
        var isUploading = false
        // Newest first: that is the match people are waiting for.
        for id in store.recordings.filter({ $0.apiUrl == apiUrl && $0.isFinished && $0.hasFiles }).map(\.id) {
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
                }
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
        case .failed: return recording.upload?.sentManifest != nil && recording.upload?.completed == true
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
        var status = try await ask(about: recording)
        guard store[id] != nil else { return .nothing }
        apply(status, to: id)

        for _ in 0..<4 {
            switch status.state {
            case .done, .notNeeded:
                await cancelUploads(of: id)
                store.deleteFiles(id)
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

            // What iOS already has is left to it. The last file wakes us up.
            if !(await uploads(of: id)).isEmpty {
                current = id
                return .uploading
            }

            let clips = UploadPlan.clipFiles(now.manifest)
            let missing = UploadPlan.order(status.missing, clips: clips)
            var batch = missing
            if now.upload?.clipsCompleted != true, !clips.isEmpty {
                batch = missing.filter(clips.contains)
                if batch.isEmpty {
                    let answer = try await api.complete(.clips, of: id, at: now.apiUrl)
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
                apply(answer.status, to: id)
                status = answer.status
                if answer.complete {
                    store.update(id) { $0.note { $0.completed = true; $0.error = nil } }
                    failures = 0
                    if status.state == .waiting {
                        polls += 1
                        return .processing
                    }
                    continue
                }
                if (status.state != .waiting && status.state != .failed) || status.missing.isEmpty { return .failed }
                batch = status.missing
                if rejected(id) > 3 {
                    store.update(id) { $0.note { $0.error = "Klubbens plattform saknar delar av inspelningen. Appen försöker igen." } }
                    return .failed
                }
            }
            try await upload(batch, of: now)
            return .uploading
        }
        return .failed
    }

    /// Tells the platform what the recording holds, or asks how it stands when
    /// it already knows.
    private func ask(about recording: StoredRecording) async throws -> RecordingStatus {
        let id = recording.id
        let manifest = UploadPlan.final(recording.manifest) { [store] in Self.size($0, of: id, in: store) }
        let fingerprint = UploadPlan.fingerprint(manifest)
        if recording.upload?.sentManifest == fingerprint {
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
                $0.sentManifest = fingerprint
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
        let files = files.filter { Self.size($0, of: id, in: store) != nil }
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
            guard let at = recording.upload?.filesDeletedAt, now.timeIntervalSince(at) > Self.keepsEntryFor else { continue }
            try? store.delete(recording.id)
        }
    }

    private static func size(_ file: String, of id: String, in store: RecordingStore) -> Int? {
        let path = store.url(file, of: id).path
        return (try? FileManager.default.attributesOfItem(atPath: path))?[.size] as? Int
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
