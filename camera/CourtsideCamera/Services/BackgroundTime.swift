import UIKit

/// The few seconds iOS gives to finish something when the app leaves the screen.
///
/// They have to be given back in time: iOS ends an app that still holds them when
/// they run out, and with it a recording that was being written down.
@MainActor
final class BackgroundTime {
    private var id = UIBackgroundTaskIdentifier.invalid
    private let giveBack: @MainActor (UIBackgroundTaskIdentifier) -> Void

    /// `ask` and `giveBack` are for tests.
    init(
        _ name: String,
        ask: @MainActor (String, @escaping @MainActor @Sendable () -> Void) -> UIBackgroundTaskIdentifier = {
            UIApplication.shared.beginBackgroundTask(withName: $0, expirationHandler: $1)
        },
        giveBack: @escaping @MainActor (UIBackgroundTaskIdentifier) -> Void = { UIApplication.shared.endBackgroundTask($0) }
    ) {
        self.giveBack = giveBack
        id = ask(name) { [weak self] in self?.end() }
    }

    /// Safe to call twice.
    func end() {
        guard id != .invalid else { return }
        giveBack(id)
        id = .invalid
    }
}
