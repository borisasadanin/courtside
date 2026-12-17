import SwiftUI

struct ContentView: View {
    @StateObject private var pairing = Pairing.shared
    @State private var session: MatchSession?
    /// The match just stopped, while its result is being asked for.
    @State private var finishedMatch: FinishedMatch?

    var body: some View {
        screen
            .alert(
                "Parningskoden användes inte",
                isPresented: Binding(
                    get: { pairing.linkNotice != nil },
                    set: { if !$0 { pairing.linkNotice = nil } }
                )
            ) {
                Button("OK", role: .cancel) {}
            } message: {
                Text(pairing.linkNotice ?? "")
            }
            .sheet(item: $finishedMatch) { match in
                MatchResultView(match: match) { finishedMatch = nil }
            }
    }

    @ViewBuilder
    private var screen: some View {
        if !pairing.isPaired {
            // Nothing can be done before the camera knows which club it serves.
            PairingView()
                .transition(.opacity)
        } else if let current = session {
            MatchScreen(session: current) { match in
                session = nil
                finishedMatch = match
            }
            .id(current.id)
            .transition(.move(edge: .trailing))
        } else {
            StartView(session: $session)
                .transition(.move(edge: .leading))
        }
    }
}
