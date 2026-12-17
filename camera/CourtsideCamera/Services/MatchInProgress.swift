import Foundation

/// The match being filmed, on disk, so the app can ask "Fortsätt matchen?" after
/// a crash or after being swiped away (#262).
@MainActor
final class MatchInProgress: ObservableObject {
    static let shared = MatchInProgress()

    struct Match: Codable, Equatable {
        let apiUrl: String
        /// Nil when it is filmed without being broadcast.
        var streamId: String?
        var joinId: String?
        var matchId: String?
        var cameraName: String
        var team: String
        var opponent: String
        var matchDate: String
        let startedAt: Date
        var pauseType: PauseType?
        var recordingId: String?

        var title: String { Self.title(team, opponent) }

        static func title(_ team: String, _ opponent: String) -> String {
            let names = [team, opponent].filter { !$0.isEmpty }
            return names.isEmpty ? "Matchen" : names.joined(separator: " – ")
        }
    }

    /// Later than this it is another match. The platform counts the same.
    static let maxAge: TimeInterval = 12 * 3600

    @Published private(set) var match: Match?

    private let defaults: UserDefaults
    private let key = "courtside_match_in_progress"

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        reload()
    }

    /// Look again: nothing can be read before the phone has been unlocked after a
    /// restart, and iOS may start the app then, for an upload.
    func reload() {
        guard match == nil else { return }
        match = defaults.data(forKey: key).flatMap { try? JSONDecoder().decode(Match.self, from: $0) }
    }

    /// The match that may still be gone on with, whichever club it is for. Every
    /// other recording that was left open is of a match that is over.
    func mayGoOn(now: Date = Date()) -> Match? {
        match.flatMap { now.timeIntervalSince($0.startedAt) < Self.maxAge ? $0 : nil }
    }

    /// The match to ask about, or nil when there is none, it is too old, or it
    /// was filmed for another club.
    func unfinished(apiUrl: String?, now: Date = Date()) -> Match? {
        guard let match, match.apiUrl == apiUrl, now.timeIntervalSince(match.startedAt) < Self.maxAge else { return nil }
        return match
    }

    /// Called when the match screen opens. Going on after a crash keeps the
    /// time the match began.
    func begin(_ session: MatchSession, apiUrl: String, now: Date = Date()) {
        let old = session.isContinuation ? unfinished(apiUrl: apiUrl, now: now) : nil
        save(Match(
            apiUrl: apiUrl,
            streamId: session.stream?.id,
            joinId: session.stream?.joinId,
            matchId: session.matchId,
            cameraName: session.cameraName,
            team: session.team,
            opponent: session.opponent,
            matchDate: session.matchDate,
            startedAt: old?.startedAt ?? now,
            // The platform resumes a broadcast that comes back. A match that is
            // only recorded goes on in its pause.
            pauseType: session.isRecordingOnly ? old?.pauseType : nil,
            recordingId: session.continuesRecordingId
        ))
    }

    /// The recording made of the match, so it can go on in the same one.
    func setRecording(_ id: String) { change { $0.recordingId = id } }

    /// Follows the buttons: `EventOutbox` calls it for a broadcast match.
    func setPaused(_ type: PauseType?) { change { $0.pauseType = type } }

    /// "Sluta sända, fortsätt spela in" (#301): the match goes on without its
    /// stream. Before the stop is sent, which otherwise ends the match here too.
    func leaveBroadcast() {
        change {
            $0.streamId = nil
            $0.joinId = nil
        }
    }

    /// The match is over.
    func clear() { save(nil) }

    private func change(_ edit: (inout Match) -> Void) {
        guard var match else { return }
        edit(&match)
        save(match)
    }

    private func save(_ new: Match?) {
        guard new != match else { return }
        match = new
        if let new, let data = try? JSONEncoder().encode(new) {
            defaults.set(data, forKey: key)
        } else {
            defaults.removeObject(forKey: key)
        }
    }
}
