import SwiftUI
import UserNotifications

/// "Fortsätt matchen?", first on the start screen after a crash or a swipe-away (#262).
struct ResumeMatchCard: View {
    let match: MatchInProgress.Match
    /// What is going on, or what went wrong, after "Fortsätt".
    let note: String?
    let isWorking: Bool
    /// Offered from the start and while it connects: on a bad network every
    /// minute of waiting is a minute of the match.
    let recordOnly: (() -> Void)?
    let goOn: () -> Void
    let end: () -> Void

    @ObservedObject private var club = Club.shared
    @State private var asksToEnd = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Fortsätt matchen?")
                .font(.headline)
                .accessibilityAddTraits(.isHeader)
            Text(text)
                .font(.subheadline)
                .foregroundColor(.white.opacity(0.8))
                .fixedSize(horizontal: false, vertical: true)
            if let note {
                Text(note)
                    .font(.footnote)
                    .foregroundColor(.orange)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Button(action: goOn) {
                HStack(spacing: 8) {
                    if isWorking { ProgressView().tint(club.onAccent) }
                    Text(isWorking ? "Ansluter..." : "Fortsätt")
                        .fontWeight(.semibold)
                }
                .frame(maxWidth: .infinity, minHeight: 50)
                .background(club.accent)
                .foregroundColor(club.onAccent)
                .cornerRadius(8)
            }
            .disabled(isWorking)
            if let recordOnly {
                Button("Spela in utan att sända", action: recordOnly)
                    .frame(maxWidth: .infinity, minHeight: 44)
            }
            Button("Matchen är slut") { asksToEnd = true }
                .frame(maxWidth: .infinity, minHeight: 44)
                .foregroundColor(.white.opacity(0.8))
        }
        .font(.subheadline)
        .foregroundColor(.white)
        .tint(club.accent)
        .padding(16)
        .background(Color(white: 0.12))
        .cornerRadius(10)
        .overlay(RoundedRectangle(cornerRadius: 10).stroke(club.accent, lineWidth: 1))
        .confirmationDialog("Är matchen slut?", isPresented: $asksToEnd, titleVisibility: .visible) {
            Button("Ja, avsluta", role: .destructive, action: end)
        } message: {
            Text("Den går inte att fortsätta sedan.")
        }
    }

    private var text: String {
        let what = match.streamId == nil ? "Du spelade in" : "Du sände"
        let pause = match.pauseType == nil ? "" : " Den var pausad, och filmningen startar igen när du fortsätter."
        return "\(what) \(match.title) när appen stängdes.\(pause)"
    }
}

/// Once, before the first match: why the app wants to send notifications, and
/// Stör ej, which iOS lets only the user turn on (#269, #294).
struct BeforeFilmingView: View {
    let done: () -> Void
    @ObservedObject private var club = Club.shared
    @State private var isAsking = false

    private static let key = "courtside_asked_notifications"
    static var isNeeded: Bool { !UserDefaults.standard.bool(forKey: key) }

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            Text("Innan du filmar").font(.title2.bold())
            point("moon.fill", "Slå på Stör ej", "Svep ner från skärmens övre högra hörn och tryck på månen. Annars kan ett samtal stanna filmningen.")
            point("bell.fill", "Tillåt aviseringar", "Då säger telefonen till om filmningen står still, och om en match inte har laddats upp.")
            Spacer(minLength: 0)
            Button {
                isAsking = true
                Task {
                    _ = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])
                    UserDefaults.standard.set(true, forKey: Self.key)
                    UploadReminders.shared.sync(RecordingStore.shared.recordings, again: true)
                    done()
                }
            } label: {
                Text("Fortsätt")
                    .fontWeight(.semibold)
                    .frame(maxWidth: .infinity, minHeight: 50)
                    .background(club.accent)
                    .foregroundColor(club.onAccent)
                    .cornerRadius(10)
            }
            .disabled(isAsking)
        }
        .foregroundColor(.white)
        .padding(24)
        .halfSheet()
        .interactiveDismissDisabled(isAsking)
    }

    private func point(_ icon: String, _ title: String, _ text: String) -> some View {
        HStack(alignment: .top, spacing: 14) {
            Image(systemName: icon)
                .font(.title3)
                .foregroundColor(club.accent)
                .frame(width: 28)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.headline)
                Text(text)
                    .font(.subheadline)
                    .foregroundColor(.white.opacity(0.7))
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}

/// "Vilken match är det här?" about a recording with typed teams (#299).
struct MatchQuestionView: View {
    let recording: StoredRecording
    let matches: [ScheduledMatch]
    let answer: (ScheduledMatch?) -> Void
    @ObservedObject private var club = Club.shared

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    Text("Du spelade in \(MatchInProgress.Match.title(recording.manifest.team, recording.manifest.opponent)). Är det någon av dagens matcher i schemat?")
                        .font(.subheadline)
                        .fixedSize(horizontal: false, vertical: true)
                    ForEach(matches) { match in
                        choice("\(match.ownTeam.name) – \(match.opponent.name)", match.time) { answer(match) }
                    }
                    choice("Nej, det är en annan match", nil) { answer(nil) }
                }
                .foregroundColor(.white)
                .padding(20)
            }
            .navigationTitle("Vilken match är det?")
            .navigationBarTitleDisplayMode(.inline)
        }
        .halfSheet()
    }

    private func choice(_ title: String, _ detail: String?, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack {
                Text(title).font(.subheadline.bold()).multilineTextAlignment(.leading)
                Spacer()
                if let detail { Text(detail).font(.caption).foregroundColor(.white.opacity(0.6)) }
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color(white: 0.16))
            .cornerRadius(8)
        }
    }
}

extension View {
    /// Half the screen, and solid: in iOS 26 a low sheet is glass, and the
    /// coloured rows behind it make it hard to read in a gym.
    @ViewBuilder
    func halfSheet() -> some View {
        if #available(iOS 16.4, *) {
            presentationDetents([.medium, .large]).presentationBackground(Color(white: 0.11))
        } else {
            presentationDetents([.medium, .large])
        }
    }
}
