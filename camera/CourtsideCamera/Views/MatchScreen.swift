import SwiftUI

/// The one place that opens the match screen: from the start screen, live or
/// only recording, and after "Fortsätt matchen?".
struct MatchScreen: View {
    let session: MatchSession
    /// The match with its result still to ask for, or nil.
    let onStop: (FinishedMatch?) -> Void

    var body: some View {
        StreamView(session: session, onChange: { Self.follow($0) }, onStop: stopped)
            .onAppear {
                // Uploads stand still while filming, and from now on a crash is
                // asked about.
                RecordingUploader.shared.isFilming = true
                if let id = session.continuesRecordingId { RecordingUploader.shared.goesOn(with: id) }
                if let apiUrl = Pairing.shared.credentials?.apiUrl {
                    MatchInProgress.shared.begin(session, apiUrl: apiUrl)
                }
                RecordingOnlyNotice.shared.begin(session)
            }
    }

    /// What happens in the match, for "Fortsätt matchen?" and for the viewers.
    static func follow(
        _ change: StreamView.Change, match: MatchInProgress? = nil, notice: RecordingOnlyNotice? = nil
    ) {
        let (match, notice) = (match ?? .shared, notice ?? .shared)
        switch change {
        case .recording(let id): match.setRecording(id)
        case .paused(let type): match.setPaused(type)
        case .broadcastEnded: match.leaveBroadcast()
        case .recordingOnly(let session): notice.begin(session)
        }
    }

    private func stopped(_ match: FinishedMatch?) {
        MatchInProgress.shared.clear()
        RecordingOnlyNotice.shared.end()
        onStop(match)
        RecordingUploader.shared.isFilming = false
    }
}
