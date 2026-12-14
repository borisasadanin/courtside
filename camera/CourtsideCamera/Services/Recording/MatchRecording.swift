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
    /// Stopped because the phone is full.
    @Published private(set) var isFull = false
    /// Writing failed. It is tried again every few seconds.
    @Published private(set) var hasFailed = false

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

    private let store: RecordingStore
    private let apiUrl: String
    private let allowsCopies: Bool
    private let recordingQuality: StreamQuality
    /// Kept here until there is something to keep it with: a match filmed with
    /// "Ingen lokal inspelning" leaves nothing on the phone.
    private var draft: RecordingManifest?
    private var isPaused = false
    private var isAway = false
    private var isFinished = false
    /// Stars pressed while recording was on its way, before the first, late
    /// picture. Not those from a pause, which have no place in any part.
    private var starsWaiting: Set<String> = []
    /// The newest part that is open.
    private var openPart: Int? { didSet { isRecording = openPart != nil } }
    private static let log = Logger(subsystem: Bundle.main.bundleIdentifier ?? "CourtsideCamera", category: "recording")

    init(
        session: MatchSession,
        choice: RecordingChoice = RecordingSettings.choice,
        quality: StreamQuality? = nil,
        liveQuality: StreamQuality = .saved,
        store: RecordingStore? = nil,
        apiUrl: String = PairingStore.shared.credentials?.apiUrl ?? "",
        allowsCopies: Bool? = nil
    ) {
        self.session = session
        let id = session.continuesRecordingId ?? UUID().uuidString.lowercased()
        self.id = id
        streamId = session.stream?.id
        // Filming without a broadcast is nothing but the recording.
        self.choice = session.isRecordingOnly ? .better : choice
        let saved = RecordingSettings.quality
        recordingQuality = quality ?? (saved.requires1080p && !StreamQuality.deviceSupports1080p ? .low : saved)
        self.liveQuality = session.isRecordingOnly ? nil : liveQuality
        let store = store ?? .shared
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

        // Not the manifest's number alone: a part that gave nothing is not in it.
        let folder = store.folder(id)
        let used = ((try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? [])
            .compactMap { $0.hasPrefix("p") ? Int($0.dropFirst()) : nil }
        let last = max(used.max() ?? 0, manifest.parts.map(\.n).max() ?? 0)
        let relay = Relay()
        recorder = LocalRecorder(folder: folder, nextPart: last + 1) { event in
            // In order: the main queue, not a task each.
            DispatchQueue.main.async { MainActor.assumeIsolated { relay.target?.received(event) } }
        }
        relay.target = self
        if previous != nil {
            store.update(id) {
                $0.manifest = manifest
                $0.isFinished = false
            }
        }
    }

    /// Breaks the knot between the recorder and its owner.
    private final class Relay: @unchecked Sendable { weak var target: MatchRecording? }

    var manifest: RecordingManifest? { store[id]?.manifest ?? draft }

    /// The quality that is wanted now. Nil for "Ingen lokal inspelning".
    var quality: StreamQuality? {
        switch choice {
        case .better: return recordingQuality
        case .sameAsLive: return liveQuality ?? recordingQuality
        case .off: return nil
        }
    }

    /// Whether changing to "Samma som sändningen" would spare the phone anything.
    var canBeLighter: Bool {
        guard choice == .better, let liveQuality else { return false }
        return liveQuality.videoBitRate < recordingQuality.videoBitRate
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

    /// The broadcast is over and the recording goes on, switched on if it was off (#301).
    func stopBroadcasting() {
        session.stream = nil
        session.continuesRecordingId = id
        choice = .better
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

    func setFull(_ full: Bool) {
        guard full != isFull else { return }
        isFull = full
        if full { recorder.close(.space) }
        record()
    }

    /// The match is over. Returns once everything is on disk.
    func finish() async {
        guard !isFinished else { return }
        isFinished = true
        recorder.close(.stop)
        await recorder.settle()
        // What the recorder reported is on its way over the main queue.
        await withCheckedContinuation { done in DispatchQueue.main.async { done.resume() } }
        store.finish(id)
    }

    // MARK: -

    /// What should be recorded at this moment. Nil when nothing should.
    private var wanted: StreamQuality? { isPaused || isAway || isFull || isFinished ? nil : quality }

    private func record() {
        if let wanted { recorder.record(wanted) }
    }

    private func received(_ event: LocalRecorder.Event) {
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
            changePart(n) { $0.pieces.append(piece) }
        case .closed(let n, let end):
            if openPart == n { openPart = nil }
            changePart(n) { $0.ended = end }
            change { manifest in
                // The picture from the very last moment may never have come.
                if let part = manifest.parts.first(where: { $0.n == n }) {
                    for i in manifest.events.indices where manifest.events[i].part == n {
                        manifest.events[i].offset = min(manifest.events[i].offset ?? 0, part.duration)
                    }
                }
                manifest.dropEmptyParts()
            }
            if end == .space { setFull(true) }
        case .failed(let n, let error):
            Self.log.error("Recording part \(n) failed: \(error.localizedDescription, privacy: .public)")
            hasFailed = true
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

    /// Puts the recording on the phone, now that there is something in it.
    private func keep() {
        guard let manifest = draft else { return }
        do {
            try store.add(StoredRecording(manifest: manifest, apiUrl: apiUrl, allowsCopies: allowsCopies))
            draft = nil
            onKept?()
        } catch {
            Self.log.error("Could not save the recording: \(error.localizedDescription, privacy: .public)")
        }
    }

    private func changePart(_ n: Int, _ change: (inout RecordingManifest.Part) -> Void) {
        self.change { manifest in
            guard let i = manifest.parts.firstIndex(where: { $0.n == n }) else { return }
            change(&manifest.parts[i])
        }
    }

    private func change(_ change: (inout RecordingManifest) -> Void) {
        if draft != nil { change(&draft!) } else { store.update(id) { change(&$0.manifest) } }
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
