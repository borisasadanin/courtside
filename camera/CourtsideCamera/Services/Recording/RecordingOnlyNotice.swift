import Foundation

/// Tells the viewers "Matchen läggs upp efteråt" while a match is filmed without
/// being broadcast, as soon as the phone has a network (#297, #300).
@MainActor
final class RecordingOnlyNotice {
    static let shared = RecordingOnlyNotice()

    private let api: APIService
    private let store: RecordingStore
    private let pause: Duration
    private var work: Task<Void, Never>?

    init(api: APIService = .shared, pause: Duration = .seconds(30), store: RecordingStore? = nil) {
        self.store = store ?? .shared
        self.api = api
        self.pause = pause
    }

    func begin(_ session: MatchSession, recordingId: String? = nil) {
        end()
        guard session.isRecordingOnly, let apiUrl = api.apiUrl else { return }
        work = Task { [api, pause, store] in
            while !Task.isCancelled {
                if await Self.tell(session, api: api, apiUrl: apiUrl, recordingId: recordingId, store: store) { return }
                try? await Task.sleep(for: pause)
            }
        }
    }

    /// The match is over. What has been told stays until the replay is there.
    func end() {
        work?.cancel()
        work = nil
    }

    /// Returns whether there is nothing more to try.
    static func tell(
        _ session: MatchSession, api: APIService, apiUrl: String,
        recordingId: String? = nil, store: RecordingStore? = nil
    ) async -> Bool {
        if session.matchId == nil {
            // Typed without a schedule at hand. If the day has other matches, the
            // photographer is asked afterwards which one it was (#299). Telling
            // now would make a match of a name that may be misspelled.
            guard let matches = await api.fetchMatches(on: session.matchDate) else { return false }
            if MatchQuestion.isOpen(team: session.team, opponent: session.opponent, matches: matches) { return true }
        }
        do {
            try Task.checkCancellation()
            let match = try await api.setRecordingOnly(
                true, matchId: session.matchId, team: session.team, opponent: session.opponent,
                recordingId: recordingId, matchDate: session.matchDate, to: apiUrl
            )
            if let recordingId, let match {
                store?.update(recordingId, flushed: true) { $0.note { $0.noticeMatchId = match } }
            }
            return true
        } catch APIError.serverError(let status, _) {
            // A refusal is the same next time.
            return (400...499).contains(status) && status != 408 && status != 429
        } catch {
            return false
        }
    }
}

/// "Vilken match är det här?", asked once about a recording whose match is not
/// in the schedule (#299). The upload never waits for the answer.
enum MatchQuestion {
    /// Whether there is something to ask: matches that day, none with these teams.
    static func isOpen(team: String, opponent: String, matches: [ScheduledMatch]) -> Bool {
        // A background upload can already have created a match from the
        // very spelling that needs correcting. Only the schedule confirms it.
        let schedule = matches.filter { $0.source != "camera" }
        return !schedule.isEmpty && !schedule.contains {
            same($0.ownTeam.name, team) && same($0.opponent.name, opponent)
        }
    }

    private static func same(_ a: String, _ b: String) -> Bool {
        a.trimmingCharacters(in: .whitespaces).compare(
            b.trimmingCharacters(in: .whitespaces), options: .caseInsensitive
        ) == .orderedSame
    }

    /// The newest recording to ask about, also when it was uploaded before there
    /// was time to ask: the platform takes the answer afterwards.
    @MainActor
    static func candidate(_ recordings: [StoredRecording], apiUrl: String?) -> StoredRecording? {
        recordings.first {
            $0.apiUrl == apiUrl && $0.isFinished && ($0.hasFiles || $0.status?.state == .done) && $0.manifest.mode == .local
                && $0.manifest.matchId == nil && $0.upload?.askedForMatch != true
                && $0.status?.state != .deleted
        }
    }
}
