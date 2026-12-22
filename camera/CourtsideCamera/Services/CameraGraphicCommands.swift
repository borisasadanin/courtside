import Foundation
import Combine

struct CameraGraphicEvent: Codable, Equatable {
    var version = 1
    let id: String
    let matchId: String
    let cameraId: String
    let type: String
    let matchTimeMs: Int
    var durationMs: Int? = nil
    var targetId: String? = nil
    var timebaseId: String? = nil
    var reason: String? = nil
}

struct CameraGraphicAcknowledgement: Decodable {
    let id: String
    let endsAtMs: Int?
}

/// Live commands are sent once; they must never enter the recording outbox.
@MainActor final class CameraGraphicCommands: ObservableObject {
    typealias Transport = (CameraGraphicEvent) async throws -> CameraGraphicAcknowledgement
    @Published private(set) var activeID: String?
    @Published private(set) var remainingSeconds = 0
    @Published private(set) var pending = false
    private let transport: Transport
    private let now: () -> TimeInterval
    private let matchTime: () -> Int?
    private let timebaseId: String?
    private var generation = 0
    private var deadline: TimeInterval = 0
    private var timer: Task<Void, Never>?
    var matchId: String
    let cameraId: String

    init(matchId: String, cameraId: String, timebaseId: String? = nil,
         now: @escaping () -> TimeInterval = { ProcessInfo.processInfo.systemUptime }, matchTime: @escaping () -> Int?, transport: @escaping Transport) {
        self.matchId = matchId; self.cameraId = cameraId; self.now = now; self.timebaseId = timebaseId
        self.matchTime = matchTime; self.transport = transport
    }

    func reset(matchId: String? = nil) {
        generation += 1; timer?.cancel(); timer = nil
        activeID = nil; remainingSeconds = 0; pending = false
        if let matchId = matchId { self.matchId = matchId }
    }
    func show(_ graphic: GraphicsPreferences.Graphic, seconds: Int) async {
        guard !pending, activeID == nil, (1...300).contains(seconds), let time = matchTime(), time >= 0 else { return }
        generation += 1
        let token = generation, id = UUID().uuidString
        let sent = now()
        pending = true
        let event = CameraGraphicEvent(id: id, matchId: matchId, cameraId: cameraId, type: graphic == .panel ? "show-panel" : "show-scoreboard", matchTimeMs: time, durationMs: seconds * 1000, timebaseId: timebaseId)
        let reply: CameraGraphicAcknowledgement
        do { reply = try await transport(event) } catch {
            if generation == token { reset() }; return
        }
        guard generation == token else { return }
        pending = false
        guard reply.id == id, let confirmedEnd = reply.endsAtMs, confirmedEnd > time else { return }
        let end = sent + min(Double(seconds), (Double(confirmedEnd) - Double(time)) / 1000)
        guard now() < end else { return }
        deadline = end; activeID = id; refresh()
        timer = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 200_000_000)
                guard !Task.isCancelled, let self = self else { return }
                self.refresh()
                if self.activeID == nil { return }
            }
        }
    }
    func refresh() {
        guard activeID != nil else { return }
        remainingSeconds = max(0, Int(ceil(deadline - now())))
        if remainingSeconds == 0 { reset() }
    }
    func close() async {
        guard !pending, let id = activeID, let time = matchTime(), time >= 0 else { return }
        let token = generation
        pending = true
        let event = CameraGraphicEvent(id: UUID().uuidString, matchId: matchId, cameraId: cameraId, type: "close", matchTimeMs: time, targetId: id, timebaseId: timebaseId)
        let acknowledgement = try? await transport(event)
        guard generation == token else { return }
        pending = false
        if acknowledgement?.id == event.id { reset() }
    }
}
