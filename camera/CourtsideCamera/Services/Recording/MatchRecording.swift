import Foundation
import HaishinKit
import OSLog

/// The local recording of the match being filmed: turns what happens on the
/// screen into parts and events, and writes them down at once (#272–#274).
///
/// The broadcast knows nothing of it. Everything here may fail without the
/// broadcast noticing.
@MainActor
final class MatchRecording: ObservableObject {
    /// What the photographer has chosen, for this match only.
    @Published private(set) var choice: RecordingChoice
    /// Whether what the camera sees is being saved on the phone.
    @Published private(set) var isRecording = false
    /// Stopped because the phone is full. The only place that says so: whether the
    /// phone told us there was little left or a file did not fit, the screen and
    /// the warnings read it here. It goes on by itself when there is room.
    var isFull: Bool { phoneIsFull || hasRunOut }
    /// What `FilmingConditions` says about the free space.
    @Published private var phoneIsFull = false
    /// A file did not fit, also when the phone says that there is room. Until the
    /// next one that does.
    @Published private(set) var hasRunOut = false
    /// Writing failed. It is tried again every few seconds.
    @Published private(set) var hasFailed = false
    /// Why nothing is saved on the phone although it should be.
    @Published private(set) var trouble: Trouble?

    enum Trouble: Equatable { case full, failed, noPicture }

    let id: String
    @Published private(set) var session: MatchSession
    /// The match's broadcast, also after it was stopped. Nil if there never was one.
    let streamId: String?
    private(set) var liveQuality: StreamQuality?
    let recorder: LocalRecorder
    /// The pause a match filmed without a broadcast was in when the app went
    /// away. The platform itself resumes a broadcast that comes back.
    let pausedAs: PauseType?
    /// Called when there is something on the phone.
    var onKept: (() -> Void)?
    private var hasLocalPiece = false
    private var onLocalPiece: (() -> Void)?

    /// Opening a writer is not enough to promise viewers a replay (#314).
    /// A stop of the preceding broadcast may finish after the first piece.
    func whenRecordedLocally(_ notify: @escaping () -> Void) {
        guard session.isRecordingOnly, !isFinished else { return }
        if hasLocalPiece { notify() } else { onLocalPiece = notify }
    }

    private let store: RecordingStore
    private let apiUrl: String
    private let allowsCopies: Bool
    private let recordingQuality: StreamQuality
    /// Kept here until there is something to keep it with: a match filmed with
    /// "Ingen lokal inspelning" leaves nothing on the phone.
    private var draft: RecordingManifest?
    private var hasStoppedBroadcasting = false
    private var isPaused = false
    private var isAway = false
    private var isFinished = false
    /// After a file that did not fit, until it is time to try again.
    private var isHeldForSpace = false
    private var retry: Task<Void, Never>?
    private let retryWhenFull: Duration
    private let freeSpace: () -> Int64?
    private var patience: Task<Void, Never>?
    /// How long the camera may take to give a picture before something is said.
    private static let patienceSeconds: Double = 8
    /// Stars pressed while recording was on its way, before the first, late
    /// picture. Not those from a pause, which have no place in any part.
    private var starsWaiting: Set<String> = []
    /// The newest part that is open.
    private var openPart: Int? {
        didSet {
            isRecording = openPart != nil
            lookForTrouble()
        }
    }
    private static let log = Logger(subsystem: Bundle.main.bundleIdentifier ?? "CourtsideCamera", category: "recording")

    init(
        session: MatchSession,
        choice: RecordingChoice = RecordingSettings.choice,
        quality: StreamQuality? = nil,
        liveQuality: StreamQuality = .saved,
        store: RecordingStore? = nil,
        apiUrl: String = PairingStore.shared.credentials?.apiUrl ?? "",
        allowsCopies: Bool? = nil,
        retryWhenFull: Duration = .seconds(20),
        freeSpace: @escaping () -> Int64? = RecordingSpace.free
    ) {
        self.session = session
        self.retryWhenFull = retryWhenFull
        self.freeSpace = freeSpace
        let store = store ?? .shared
        // The one to go on with may not have been readable when the app started.
        store.reload()
        // If it still is not, this is a recording of its own. Writing a new
        // manifest over the first half of the match would lose that half.
        let id = session.continuesRecordingId.flatMap { store.isTaken($0) ? nil : $0 } ?? UUID().uuidString.lowercased()
        self.id = id
        streamId = session.stream?.id
        // Filming without a broadcast is nothing but the recording.
        self.choice = session.isRecordingOnly ? .better : choice
        let saved = RecordingSettings.quality
        recordingQuality = quality ?? (saved.requires1080p && !StreamQuality.deviceSupports1080p ? .low : saved)
        self.liveQuality = session.isRecordingOnly ? nil : liveQuality
        self.store = store
        self.apiUrl = apiUrl
        self.allowsCopies = allowsCopies ?? Club.shared.allowsCopies

        // The platform may have made a new stream for a match that is gone on with.
        let previous = store[id]
        var manifest = previous?.manifest ?? RecordingManifest(
            recordingId: id, mode: session.isRecordingOnly ? .local : .live, streamIds: [], matchId: session.matchId,
            cameraName: session.cameraName, team: session.team, opponent: session.opponent, matchDate: session.matchDate,
            startedAt: Date(), parts: [], events: []
        )
        manifest.begin(session, liveQuality: self.liveQuality)
        if previous == nil { draft = manifest }
        pausedAs = manifest.openPause
        isPaused = pausedAs != nil

        // Not the manifest's number alone: there may be pieces it does not know of.
        let used = store.partsOnDisk(id).filter { !store.piecesOnDisk(id, part: $0).isEmpty }
        let last = max(used.max() ?? 0, manifest.parts.map(\.n).max() ?? 0)
        let relay = Relay()
        recorder = LocalRecorder(folder: store.folder(id), nextPart: last + 1) { event in
            // In order: the main queue, not a task each.
            DispatchQueue.main.async { MainActor.assumeIsolated { relay.target?.received(event) } }
        }
        relay.target = self
        if previous != nil {
            store.update(id, flushed: true) {
                $0.manifest = manifest
                $0.isFinished = false
                // A match that was broadcast goes on without being so.
                if session.isRecordingOnly, manifest.mode == .live { $0.note { $0.promisedRest = true } }
            }
        }
    }

    /// Breaks the knot between the recorder and its owner.
    private final class Relay: @unchecked Sendable { weak var target: MatchRecording? }

    var manifest: RecordingManifest? { store[id]?.manifest ?? draft }

    /// The quality that is wanted now. Nil for "Ingen lokal inspelning".
    var quality: StreamQuality? {
        RecordingSettings.recordedQuality(choice: choice, live: liveQuality, own: recordingQuality)
    }

    /// Capture enough detail for a later change of choice without restarting
    /// the live camera or changing its stabilization (#308).
    var captureQuality: StreamQuality {
        RecordingSettings.recordedQuality(choice: .better, live: liveQuality, own: recordingQuality) ?? recordingQuality
    }

    /// Whether the replay gets better than the broadcast.
    var isBetterThanLive: Bool {
        guard let quality, let liveQuality else { return false }
        return quality.videoBitRate > liveQuality.videoBitRate
    }

    /// Whether changing to "Samma som sändningen" would spare the phone anything.
    var canBeLighter: Bool {
        choice == .better && isBetterThanLive
    }

    // MARK: What the photographer does

    func start() {
        // Another match that was never stopped is not gone on with any more.
        for other in store.recordings where !other.isFinished && other.id != id { store.finishLeftOver(other.id) }
        record()
    }

    /// Takes effect between two frames. The broadcast is not touched.
    func choose(_ new: RecordingChoice) {
        guard new != choice, !session.isRecordingOnly || new != .off else { return }
        choice = new
        if new == .off { recorder.close(.off) }
        // A new choice is also the way to say "try again".
        hasFailed = false
        record()
    }

    func pause(_ type: PauseType, at time: Date = Date()) {
        isPaused = true
        recorder.close(.pause)
        log(.pause, at: time) { $0.pauseType = type.rawValue }
        record()
    }

    func resume(at time: Date = Date()) {
        isPaused = false
        log(.resume, at: time)
        record()
    }

    /// A star press, saved before the team is chosen: ours until something else is said.
    func clip(_ id: String, team: String?, at time: Date = Date()) {
        let position = recorder.position(at: LocalRecorder.now)
        if position == nil, wanted != nil { starsWaiting.insert(id) }
        log(.clip, id: id, at: time) {
            $0.team = team
            if let position { ($0.part, $0.offset) = (position.part, position.offset.rounded(toPlaces: 3)) }
        }
    }

    func setTeam(_ team: String, ofClip id: String) {
        change { manifest in
            guard let i = manifest.events.firstIndex(where: { $0.id == id }) else { return }
            manifest.events[i].team = team
        }
    }

    // MARK: What happens to the broadcast

    func wentLive() {
        guard let streamId = session.stream?.id else { return }
        log(.live) { $0.streamId = streamId }
    }

    func lostConnection() { log(.drop) }
    func wasReduced() { log(.reduced) }

    /// Store observations as history, separate from the live command outbox.
    func recordPiReading(_ sample: CameraPiSample, cameraTime: Double, uncertainty: Double?,
                         anchor: CameraScoreboardSEI.State? = nil, at time: Date = Date()) {
        guard cameraTime.isFinite, cameraTime >= 0 else { return }
        let id = "pi:\(sample.timebaseId):\(sample.sampleId)"
        let reading = RecordingManifest.Event.PiReading(
            sampleId: sample.sampleId, timebaseId: sample.timebaseId, sampleTimeMs: sample.sampleTimeMs,
            home: sample.home?.value, away: sample.away?.value, period: sample.period?.value,
            clockHundredths: sample.clock?.hundredths, clockDirection: sample.clock?.direction,
            clockStep: sample.clock?.step, uncertainty: uncertainty,
            matchTimeMs: anchor?.anchor ?? nil, clockAgeMs: anchor?.clock?.ageMilliseconds
        )
        logHistory(.piReading, id: id, cameraTime: cameraTime, at: time) { $0.piReading = reading }
    }

    func recordPiLoss(id: String, cameraTime: Double, at time: Date = Date()) {
        logHistory(.piLost, id: id, cameraTime: cameraTime, at: time)
    }

    func recordGraphic(_ graphic: CameraGraphicEvent, cameraTime: Double, at time: Date = Date()) {
        logHistory(.graphic, id: graphic.id, cameraTime: cameraTime, at: time) {
            $0.graphic = .init(version: graphic.version, matchId: graphic.matchId, cameraId: graphic.cameraId,
                               type: graphic.type, matchTimeMs: graphic.matchTimeMs,
                               durationMs: graphic.durationMs, targetId: graphic.targetId,
                               timebaseId: graphic.timebaseId, reason: graphic.reason)
        }
    }

    private func logHistory(_ kind: RecordingManifest.Event.Kind, id: String, cameraTime: Double, at time: Date,
                            fill: (inout RecordingManifest.Event) -> Void = { _ in }) {
        guard !isFinished, cameraTime.isFinite, cameraTime >= 0 else { return }
        var event = RecordingManifest.Event(id: id, type: kind, at: time)
        event.monotonicTime = cameraTime
        if let position = recorder.position(at: cameraTime) {
            event.part = position.part
            event.offset = position.offset.rounded(toPlaces: 3)
        }
        fill(&event)
        change { manifest in
            guard !manifest.events.contains(where: { $0.id == id }) else { return }
            manifest.events.append(event)
        }
    }

    /// The broadcast is over and the recording goes on, switched on if it was off (#301).
    func stopBroadcasting() {
        session.stream = nil
        session.continuesRecordingId = id
        choice = .better
        hasStoppedBroadcasting = true
        store.update(id) { $0.note { $0.promisedRest = true } }
        record()
    }

    // MARK: What happens to the phone

    /// The app is going to the background, where iOS takes the camera.
    func wentAway() {
        isAway = true
        recorder.close(.away, now: true)
        record()
    }

    func cameBack() {
        isAway = false
        record()
    }

    /// Around a change of camera, so that each camera gets its own part.
    func changeCamera(_ change: () async -> Void) async {
        recorder.close(.camera, now: true)
        await change()
        record()
    }

    /// What the phone says about its space. It stops before the phone is quite full.
    func setFull(_ full: Bool) {
        guard full != phoneIsFull else { return }
        phoneIsFull = full
        if full { recorder.close(.space) }
        record()
    }

    /// A file did not fit. Tried again now and then: something may have been
    /// deleted, and what the phone says is free is not always the truth.
    private func ranOut() {
        hasRunOut = true
        isHeldForSpace = true
        recorder.close(.space)
        lookForTrouble()
        retry?.cancel()
        retry = Task { [weak self, retryWhenFull] in
            while !Task.isCancelled {
                try? await Task.sleep(for: retryWhenFull)
                guard !Task.isCancelled, let self, !self.isFinished else { return }
                if let free = self.freeSpace(), free <= RecordingSpace.reserve { continue }
                self.isHeldForSpace = false
                self.record()
                return
            }
        }
    }

    #if DEBUG
    /// As when a file does not fit, which a test cannot bring about.
    func ranOutForTest() { ranOut() }
    #endif

    /// The match is over. Returns once everything is on disk.
    func finish() async {
        guard !isFinished else { return }
        isFinished = true
        retry?.cancel()
        lookForTrouble()
        recorder.close(.stop)
        await recorder.settle()
        // What the recorder reported is on its way over the main queue.
        await withCheckedContinuation { done in DispatchQueue.main.async { done.resume() } }
        keep()
        if let manifest = draft, store.hasPieces(id) {
            // Still not possible to write down. The pieces are there all the same.
            store.addUnsaved(stored(manifest))
            draft = nil
        }
        store.finish(id)
    }

    // MARK: -

    /// What should be recorded at this moment. Nil when nothing should.
    private var wanted: StreamQuality? {
        isPaused || isAway || phoneIsFull || isHeldForSpace || isFinished ? nil : quality
    }

    private func record() {
        if let wanted { recorder.record(wanted) }
        lookForTrouble()
    }

    private func lookForTrouble() {
        let found: Trouble?
        let isExpected = !isPaused && !isAway && !isFinished && quality != nil
        if !isExpected || (isRecording && !isFull && !hasFailed) {
            found = nil
        } else if isFull {
            found = .full
        } else if hasFailed {
            found = .failed
        } else {
            // Nothing is wrong yet: the camera takes a moment to start.
            if trouble != .noPicture, trouble != nil { trouble = nil }
            if patience == nil {
                patience = Task { [weak self] in
                    try? await Task.sleep(for: .seconds(Self.patienceSeconds))
                    guard !Task.isCancelled else { return }
                    self?.trouble = .noPicture
                }
            }
            return
        }
        patience?.cancel()
        patience = nil
        if found != trouble { trouble = found }
    }

    private func received(_ event: LocalRecorder.Event) {
        // If it could not be written down at first: once more with every piece.
        if draft?.parts.isEmpty == false { keep() }
        switch event {
        case .opened(let n, let startedAt, let quality):
            openPart = n
            keep()
            let waiting = starsWaiting
            starsWaiting = []
            change { manifest in
                manifest.parts.append(.init(
                    n: n, startedAt: startedAt, quality: quality.rawValue,
                    bitrate: quality.videoBitRate + quality.audioBitRate, initBytes: 0, pieces: []
                ))
                for i in manifest.events.indices
                where waiting.contains(manifest.events[i].id) && manifest.events[i].at >= startedAt {
                    manifest.events[i].part = n
                    manifest.events[i].offset = manifest.events[i].at.timeIntervalSince(startedAt).rounded(toPlaces: 3)
                }
            }
        case .initialized(let n, let bytes):
            changePart(n) { $0.initBytes = bytes }
        case .piece(let n, let piece):
            hasFailed = false
            hasRunOut = isHeldForSpace
            lookForTrouble()
            changePart(n) { $0.pieces.append(piece) }
            if session.isRecordingOnly, !hasLocalPiece {
                hasLocalPiece = true
                onLocalPiece?()
                onLocalPiece = nil
            }
        case .closed(let n, let end):
            if openPart == n { openPart = nil }
            change(flushed: true) { manifest in
                if let i = manifest.parts.firstIndex(where: { $0.n == n }) { manifest.parts[i].ended = end }
                // The picture from the very last moment may never have come.
                if let part = manifest.parts.first(where: { $0.n == n }) {
                    for i in manifest.events.indices where manifest.events[i].part == n {
                        manifest.events[i].offset = min(manifest.events[i].offset ?? 0, part.duration)
                    }
                }
                manifest.dropEmptyParts()
            }
        case .failed(let n, let error):
            Self.log.error("Recording part \(n) failed: \(error.localizedDescription, privacy: .public)")
            if LocalRecorder.end(for: error) == .space { ranOut() } else { hasFailed = true }
            lookForTrouble()
        }
    }

    private func log(
        _ type: RecordingManifest.Event.Kind, id: String = UUID().uuidString.lowercased(), at time: Date = Date(),
        _ fill: (inout RecordingManifest.Event) -> Void = { _ in }
    ) {
        var event = RecordingManifest.Event(id: id, type: type, at: time)
        fill(&event)
        change { $0.events.append(event) }
    }

    /// Puts the recording on the phone, now that there is something in it. Until
    /// that has worked the draft is what there is, and nothing is lost of it.
    private func keep() {
        guard let manifest = draft else { return }
        do {
            try store.add(stored(manifest))
            draft = nil
            onKept?()
        } catch {
            Self.log.error("Could not save the recording: \(error.localizedDescription, privacy: .public)")
        }
    }

    private func stored(_ manifest: RecordingManifest) -> StoredRecording {
        var recording = StoredRecording(manifest: manifest, apiUrl: apiUrl, allowsCopies: allowsCopies)
        if hasStoppedBroadcasting { recording.note { $0.promisedRest = true } }
        return recording
    }

    private func changePart(_ n: Int, _ change: (inout RecordingManifest.Part) -> Void) {
        self.change { manifest in
            guard let i = manifest.parts.firstIndex(where: { $0.n == n }) else { return }
            change(&manifest.parts[i])
        }
    }

    private func change(flushed: Bool = false, _ change: (inout RecordingManifest) -> Void) {
        if draft != nil { change(&draft!) } else { store.update(id, flushed: flushed) { change(&$0.manifest) } }
    }
}

private extension RecordingManifest {
    /// Filming starts, or goes on after the app was closed.
    mutating func begin(_ session: MatchSession, liveQuality: StreamQuality?) {
        if let streamId = session.stream?.id {
            mode = .live
            if !streamIds.contains(streamId) { streamIds.append(streamId) }
            self.liveQuality = liveQuality?.rawValue
        }
        if matchId == nil { matchId = session.matchId }
        final = false
        endedAt = nil
        // Closed in the middle of a pause, and filming again.
        if !session.isRecordingOnly, openPause != nil {
            events.append(.init(id: UUID().uuidString.lowercased(), type: .resume, at: Date()))
        }
    }

    /// The pause that has not ended.
    var openPause: PauseType? {
        guard let last = events.last(where: { $0.type == .pause || $0.type == .resume }), last.type == .pause else { return nil }
        return last.pauseType.flatMap(PauseType.init) ?? .period
    }
}

private extension Double {
    func rounded(toPlaces places: Int) -> Double {
        let scale = pow(10, Double(places))
        return (self * scale).rounded() / scale
    }
}
