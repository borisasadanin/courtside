import Foundation

/// The platform takes one highlight per five seconds, counted between presses.
/// So the star waits five seconds from the press, however long the network takes:
/// on a bad one the answer may be many seconds away, and the next goal is not.
@MainActor
final class StarCooldown: ObservableObject {
    /// A little more than the platform asks for, whose clock is not the phone's.
    nonisolated static let seconds: Double = 5.2

    @Published private(set) var isReady = true
    private let seconds: Double

    init(seconds: Double = StarCooldown.seconds) { self.seconds = seconds }

    func pressed() {
        isReady = false
        Task { [weak self, seconds] in
            try? await Task.sleep(for: .seconds(seconds))
            self?.isReady = true
        }
    }
}
