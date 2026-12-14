import SwiftUI

/// The one place that opens the match screen: from the start screen, live or
/// only recording, and after "Fortsätt matchen?".
struct MatchScreen: View {
    let session: MatchSession
    /// The match with its result still to ask for, or nil.
    let onStop: (FinishedMatch?) -> Void

    var body: some View {
        screen
            .onAppear {
                // Before the camera starts: uploads stand still while filming,
                // and from now on a crash is asked about.
                RecordingUploader.shared.isFilming = true
                if let id = session.continuesRecordingId { RecordingUploader.shared.goesOn(with: id) }
                if let apiUrl = Pairing.shared.credentials?.apiUrl {
                    MatchInProgress.shared.begin(session, apiUrl: apiUrl)
                }
                RecordingOnlyNotice.shared.begin(session)
            }
    }

    @ViewBuilder
    private var screen: some View {
        if let stream = session.stream {
            StreamView(streamInfo: stream, onStop: stopped)
        } else {
            // TODO(#255, integration): StreamView with a session that has no
            // stream. Until the recorder's branch is joined in, nothing is filmed.
            VStack(spacing: 20) {
                Text("\(session.team) – \(session.opponent)").font(.headline)
                Text("Inspelning utan sändning kopplas in här.").font(.subheadline)
                Button("Avsluta") { stopped(nil) }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Color.black)
            .foregroundColor(.white)
        }
    }

    private func stopped(_ match: FinishedMatch?) {
        MatchInProgress.shared.clear()
        RecordingOnlyNotice.shared.end()
        onStop(match)
        RecordingUploader.shared.isFilming = false
    }
}
