import Foundation

/// What the match screen is opened with, from the start screen or after a crash.
struct MatchSession: Identifiable, Equatable {
    let id = UUID()
    /// The broadcast. Nil films without sending, "Spela bara in" (#297).
    var stream: StreamInfo?
    /// The match from the schedule, when one was picked.
    var matchId: String?
    var cameraName: String
    /// As the viewers see them, or as typed.
    var team: String
    var opponent: String
    /// "YYYY-MM-DD", for the recording's manifest.
    var matchDate = ScheduledMatch.day()
    /// The recording to go on with after a crash, as a new part of it.
    var continuesRecordingId: String?
    /// The same match as before a crash, whichever stream it got.
    var isContinuation = false

    var isRecordingOnly: Bool { stream == nil }
}
