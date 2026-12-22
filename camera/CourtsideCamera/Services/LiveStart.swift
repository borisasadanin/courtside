import Foundation

/// Starts a broadcast, or goes back to one, without keeping the photographer
/// waiting on a bad network.
///
/// The screen gets its answer within `patience`. The request itself goes on: the
/// platform may have started the broadcast although its answer has not come back.
/// Asking again gives the same broadcast, so that does no harm. But when the
/// photographer films without broadcasting instead (`giveUp`), one that turns out
/// to have started is stopped, or the viewers would wait for a picture. If no
/// answer ever comes, the platform ends it itself after 15 minutes.
@MainActor
final class LiveStart {
    static let shared = LiveStart()

    /// How long the photographer waits.
    nonisolated static let patience: Double = 10

    enum Failure: LocalizedError {
        case tooSlow
        var errorDescription: String? { "Nätet är för långsamt, eller så svarar inte klubben." }
    }

    private let api: APIService
    private let outbox: EventOutbox
    private let match: MatchInProgress
    /// Broadcasts to stop once no start is waiting for an answer: one of them may
    /// still give the same broadcast back.
    private var stopLater: [String: StreamInfo] = [:]
    private let patience: Double
    /// Requests without an answer yet, and those of them nobody waits for or wants.
    private var open: Set<UUID> = []
    private var late: Set<UUID> = []
    private var givenUp: Set<UUID> = []
    /// Broadcasts the screen has been given, and those that started after it had
    /// stopped waiting.
    private var claimed: [String: StreamInfo] = [:]
    private var unclaimed: [String: StreamInfo] = [:]

    init(api: APIService = .shared, outbox: EventOutbox? = nil, match: MatchInProgress? = nil, patience: Double = LiveStart.patience) {
        self.api = api
        self.outbox = outbox ?? .shared
        self.match = match ?? .shared
        self.patience = patience
    }

    func start(
        name: String, opponent: String, team: String, matchId: String?, resumeStreamId: String? = nil
    ) async throws -> StreamInfo {
        let request = UUID()
        open.insert(request)
        let answer = await firstResult(within: patience) { [self] () -> Result<StreamInfo, Error> in
            // What was pressed before comes first: a match that was stopped without
            // a network must be ended before the same camera starts the next.
            if !outbox.items.isEmpty { _ = await firstResult(within: 5) { await self.outbox.flush() } }
            // A stop that has not gone by now is held back, so that it cannot come
            // after this start and end what it gives.
            guard !givenUp.contains(request) else {
                return settle(request, .failure(CancellationError()))
            }
            let held = outbox.holdStops()
            let result: Result<StreamInfo, Error>
            do {
                result = .success(try await api.createStream(
                    name: name, opponent: opponent, team: team, matchId: matchId, resumeStreamId: resumeStreamId,
                    graphics: CameraGraphicsTrial.startOption(matchId: matchId)
                ))
            } catch {
                result = .failure(error)
            }
            let given = try? result.get()
            outbox.releaseStops(held, reclaimed: given?.id)
            return settle(request, result)
        }
        guard let answer else {
            if open.contains(request) { late.insert(request) }
            throw Failure.tooSlow
        }
        return try answer.get()
    }

    /// The match is filmed without being broadcast after all.
    func giveUp(recovering previous: MatchInProgress.Match? = nil) {
        // A timed-out rejoin can already have replaced the saved joinId.
        // Release the saved match first so it cannot shield that new start.
        if let previous, let id = previous.streamId, previous.apiUrl == api.apiUrl {
            let accepted = claimed.removeValue(forKey: id)
            if let accepted, accepted.joinId != previous.joinId { stop(accepted) }
            _ = outbox.enqueue(.stop, streamId: id, joinId: previous.joinId)
        }
        givenUp.formUnion(open)
        unclaimed.values.forEach(stop)
        unclaimed = [:]
    }

    private func settle(_ request: UUID, _ result: Result<StreamInfo, Error>) -> Result<StreamInfo, Error> {
        open.remove(request)
        let isLate = late.remove(request) != nil
        let isGivenUp = givenUp.remove(request) != nil
        defer { stopWhenSettled() }
        guard case .success(let info) = result else { return result }
        if isGivenUp {
            stop(info)
            return .failure(CancellationError())
        }
        if !isLate {
            claimed[info.id] = info
            unclaimed[info.id] = nil
            stopLater[info.id] = nil
        } else if claimed[info.id] == nil {
            unclaimed[info.id] = info
        }
        return result
    }

    /// Never one the screen has been given, or the match being filmed: the
    /// platform gives the same broadcast to every start of the same match.
    private func stop(_ info: StreamInfo) {
        let streamId = info.id
        guard claimed[streamId] == nil, match.match?.streamId != streamId else { return }
        guard open.isEmpty else {
            stopLater[streamId] = info
            return
        }
        _ = outbox.enqueue(.stop, streamId: streamId, joinId: info.joinId)
    }

    private func stopWhenSettled() {
        guard open.isEmpty, !stopLater.isEmpty else { return }
        let stops = stopLater
        stopLater = [:]
        stops.values.forEach(stop)
    }
}
