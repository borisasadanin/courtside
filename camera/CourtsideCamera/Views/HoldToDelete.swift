import SwiftUI
import UIKit

/// Decides when a recording that exists nowhere else may be deleted (#282).
///
/// By touch the button is held for three seconds. VoiceOver, Switch Control and
/// Voice Control press a button without holding it, so for them it takes two
/// presses at least three seconds apart: as slow, and as hard to do by mistake.
struct DeleteGuard {
    static let holdSeconds: TimeInterval = 3
    /// How long after the first press the second counts.
    static let secondPressWithin: TimeInterval = 20

    private(set) var armedAt: Date?

    enum Press: Equatable {
        /// The first press: say what to do next.
        case armed
        /// Too soon after the first.
        case wait
        case delete
    }

    mutating func press(at now: Date = Date()) -> Press {
        guard let armedAt, now.timeIntervalSince(armedAt) <= Self.secondPressWithin else {
            armedAt = now
            return .armed
        }
        guard now.timeIntervalSince(armedAt) >= Self.holdSeconds else { return .wait }
        self.armedAt = nil
        return .delete
    }
}

struct HoldToDelete: View {
    let action: () -> Void

    @State private var progress: CGFloat = 0
    @State private var isHolding = false
    @State private var deleteGuard = DeleteGuard()

    var body: some View {
        VStack(spacing: 6) {
            Text(isHolding ? "Fortsätt hålla…" : "Håll in för att radera")
                .fontWeight(.semibold)
            Text("Tre sekunder")
                .font(.caption)
                .opacity(0.8)
        }
        .frame(maxWidth: .infinity, minHeight: 60)
        .foregroundColor(.red)
        .background {
            GeometryReader { geometry in
                Color.red.opacity(0.12)
                Color.red.opacity(0.35)
                    .frame(width: geometry.size.width * progress)
            }
        }
        .cornerRadius(10)
        .contentShape(Rectangle())
        .onLongPressGesture(minimumDuration: DeleteGuard.holdSeconds, maximumDistance: 60) {
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            action()
        } onPressingChanged: { pressing in
            isHolding = pressing
            withAnimation(pressing ? .linear(duration: DeleteGuard.holdSeconds) : .easeOut(duration: 0.2)) {
                progress = pressing ? 1 : 0
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Radera inspelningen")
        .accessibilityHint("Tryck två gånger, med minst tre sekunder emellan")
        .accessibilityAddTraits(.isButton)
        .accessibilityAction { pressed() }
    }

    private func pressed() {
        let message: String
        switch deleteGuard.press() {
        case .armed: message = "Inget är raderat än. Vänta tre sekunder och tryck en gång till för att radera för gott."
        case .wait: message = "Vänta lite till."
        case .delete: return action()
        }
        UIAccessibility.post(notification: .announcement, argument: message)
    }
}
