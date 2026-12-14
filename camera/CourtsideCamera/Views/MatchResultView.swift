import SwiftUI

/// A match that has just been stopped, waiting for its result.
struct FinishedMatch: Identifiable {
    /// The stream id. For a match that was not broadcast, the recording's id.
    let id: String
    /// The club's own team, entered first.
    let homeTeam: String
    let awayTeam: String
}

/// Where a result goes: to the platform for a broadcast, and into the local
/// recording, which is all there is of a match that was not (#268, #297).
@MainActor
enum MatchResult {
    static func save(
        matchId: String, home: Int, away: Int,
        outbox: EventOutbox? = nil, store: RecordingStore? = nil
    ) async -> EventOutbox.Outcome {
        let (outbox, store) = (outbox ?? .shared, store ?? .shared)
        let id = UUID().uuidString.lowercased()
        let now = Date()
        let recording = store.recordings.first { $0.id == matchId || $0.manifest.streamIds.contains(matchId) }
        if let recording {
            store.update(recording.id) {
                // A second try replaces the first.
                $0.manifest.events.removeAll { $0.type == .result }
                $0.manifest.events.append(.init(id: id, type: .result, at: now, home: home, away: away))
            }
        }
        // A match that was broadcast at first has a stream to give the result to,
        // also when it was asked for by the recording.
        guard let streamId = recording?.id == matchId ? recording?.manifest.streamIds.last : matchId else {
            return .sent(clipTeamName: nil)
        }
        return await outbox.send(.result(home: home, away: away), streamId: streamId, id: id, at: now)
    }
}

/// Asked once the broadcast has ended: how did the match finish?
///
/// The result shows on the recording's card on the website. Skipping is always
/// fine — plenty of youth matches keep no score, and the club's admin can set it
/// in Hantera afterwards.
struct MatchResultView: View {
    let match: FinishedMatch
    let onDone: () -> Void

    private enum Field { case home, away }

    @State private var home = ""
    @State private var away = ""
    @State private var isSaving = false
    @State private var saved = false
    /// Kept on the phone, to be sent when there is a network.
    @State private var isQueued = false
    @State private var errorMessage: String?
    @FocusState private var focus: Field?
    @StateObject private var club = Club.shared

    private var canSave: Bool {
        Self.isScore(home) && Self.isScore(away) && !isSaving && !saved
    }

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 20) {
                Text("Hur slutade matchen? Resultatet syns på matchkortet.")
                    .font(.subheadline)
                    .foregroundColor(.white.opacity(0.7))

                VStack(spacing: 12) {
                    scoreRow(match.homeTeam, text: $home, field: .home)
                    scoreRow(match.awayTeam, text: $away, field: .away)
                }

                if let errorMessage {
                    Text(errorMessage)
                        .font(.footnote)
                        .foregroundColor(.red)
                        .fixedSize(horizontal: false, vertical: true)
                }

                Button(action: save) {
                    HStack(spacing: 8) {
                        if isSaving {
                            ProgressView().tint(club.onAccent)
                        } else if saved {
                            Image(systemName: "checkmark")
                        }
                        Text(saved ? (isQueued ? "Sparat, skickas när nätet är tillbaka" : "Sparat") : (errorMessage == nil ? "Spara" : "Försök igen"))
                            .fontWeight(.semibold)
                    }
                    .frame(maxWidth: .infinity, minHeight: 50)
                    .background(club.accent.opacity(canSave || saved ? 1 : 0.4))
                    .foregroundColor(club.onAccent)
                    .cornerRadius(10)
                }
                .disabled(!canSave)

                Spacer(minLength: 0)
            }
            .padding(20)
            .navigationTitle("Resultat")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Hoppa över", action: onDone)
                        .disabled(isSaving || saved)
                }
                ToolbarItemGroup(placement: .keyboard) {
                    Spacer()
                    if focus == .home {
                        Button("Nästa") { focus = .away }
                    } else {
                        Button("Spara", action: save).disabled(!canSave)
                    }
                }
            }
        }
        .interactiveDismissDisabled(isSaving)
        .onAppear {
            // Straight into the own team's score.
            focus = .home
        }
    }

    private func scoreRow(_ team: String, text: Binding<String>, field: Field) -> some View {
        HStack(spacing: 12) {
            Text(team)
                .font(.headline)
                .foregroundColor(.white)
                .lineLimit(2)
                .frame(maxWidth: .infinity, alignment: .leading)
            TextField("0", text: text)
                .keyboardType(.numberPad)
                .multilineTextAlignment(.center)
                .font(.title.bold().monospacedDigit())
                .frame(width: 96, height: 56)
                .background(Color(white: 0.12))
                .cornerRadius(10)
                .overlay(
                    RoundedRectangle(cornerRadius: 10)
                        .stroke(focus == field ? club.accent : Color.clear, lineWidth: 2)
                )
                .focused($focus, equals: field)
                .accessibilityLabel("Poäng för \(team)")
                .onChange(of: text.wrappedValue) { value in
                    // Digits only, at most three: what the club accepts.
                    let digits = String(value.filter(\.isNumber).prefix(3))
                    if digits != value { text.wrappedValue = digits }
                }
        }
    }

    private func save() {
        guard canSave, let h = Int(home), let a = Int(away) else { return }
        isSaving = true
        errorMessage = nil
        Task {
            let outcome = await MatchResult.save(matchId: match.id, home: h, away: a)
            isSaving = false
            if case .refused(let message) = outcome {
                errorMessage = "Kunde inte spara (\(message)). Försök igen, eller hoppa över – admin kan sätta resultatet i Hantera."
                return
            }
            isQueued = outcome == .queued
            saved = true
            focus = nil
            try? await Task.sleep(for: .seconds(isQueued ? 2 : 1))
            onDone()
        }
    }

    private static func isScore(_ s: String) -> Bool {
        !s.isEmpty && s.count <= 3 && s.allSatisfy(\.isNumber)
    }
}
