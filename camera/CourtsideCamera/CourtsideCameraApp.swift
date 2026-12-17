import BackgroundTasks
import SwiftUI

class AppDelegate: NSObject, UIApplicationDelegate {
    func application(
        _ application: UIApplication,
        supportedInterfaceOrientationsFor window: UIWindow?
    ) -> UIInterfaceOrientationMask {
        OrientationManager.shared.supportedOrientations
    }

    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        // Also when iOS starts the app in the background for an upload.
        RecordingCopy.clean()
        BackgroundUploadCheck.register()
        RecordingUploader.shared.start()
        Task { await EventOutbox.shared.flush() }
        return true
    }

    /// Uploads are done, or need something from the app.
    func application(
        _ application: UIApplication,
        handleEventsForBackgroundURLSession identifier: String,
        completionHandler: @escaping () -> Void
    ) {
        guard identifier == RecordingUploader.sessionId else { return completionHandler() }
        RecordingUploader.shared.handleBackgroundEvents(completionHandler)
    }

    /// The phone was unlocked for the first time since it was restarted.
    func applicationProtectedDataDidBecomeAvailable(_ application: UIApplication) {
        Self.readAgain()
        Task { await EventOutbox.shared.flush() }
    }
}

extension AppDelegate {
    /// Everything that is read once when the app starts, and was empty if iOS
    /// started it before the phone had been unlocked.
    static func readAgain() {
        Pairing.shared.reload()
        Club.shared.reload()
        RecordingUploader.shared.protectedDataAvailable()
    }
}

/// Now and then iOS lets the app look at its uploads without being opened. That
/// begins the upload of a match filmed without a network once the phone is on
/// one, and deletes the files when the replay is ready. iOS decides when, so
/// nothing depends on it (#286).
enum BackgroundUploadCheck {
    static let identifier = (Bundle.main.bundleIdentifier ?? "") + ".uploads"

    static func register() {
        BGTaskScheduler.shared.register(forTaskWithIdentifier: identifier, using: .main) { task in
            MainActor.assumeIsolated {
                schedule()
                var isDone = false
                let finish = { (success: Bool) in
                    if !isDone { task.setTaskCompleted(success: success) }
                    isDone = true
                }
                task.expirationHandler = { finish(false) }
                Task {
                    AppDelegate.readAgain()
                    await EventOutbox.shared.flush()
                    RecordingUploader.shared.kick()
                    await RecordingUploader.shared.settle()
                    finish(true)
                }
            }
        }
    }

    /// Only while there is something left to do.
    @MainActor
    static func schedule() {
        let isWaiting = !EventOutbox.shared.items.isEmpty || RecordingStore.shared.recordings.contains {
            $0.hasFiles && $0.status?.state != .deleted && $0.status?.state != .failed
        }
        guard isWaiting else { return }
        let request = BGAppRefreshTaskRequest(identifier: identifier)
        request.earliestBeginDate = Date(timeIntervalSinceNow: 15 * 60)
        try? BGTaskScheduler.shared.submit(request)
    }
}

@main
struct CourtsideCameraApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) var appDelegate
    @Environment(\.scenePhase) private var scenePhase
    @ObservedObject private var network = NetworkStatus.shared

    var body: some Scene {
        WindowGroup {
            ContentView()
                // Every screen is drawn on black; in light mode the system's
                // secondary text turns dark grey and all but disappears.
                .preferredColorScheme(.dark)
                // A pairing QR scanned with the phone's own camera.
                .onOpenURL { Pairing.shared.open($0) }
                .onChange(of: scenePhase) { phase in
                    switch phase {
                    case .active:
                        // The notice that the phone has been unlocked can be missed.
                        AppDelegate.readAgain()
                        Task { await EventOutbox.shared.flush() }
                    case .background:
                        BackgroundUploadCheck.schedule()
                    default:
                        break
                    }
                }
                // What was pressed without a network goes as soon as there is one.
                .onChange(of: network.isOnline) { online in
                    if online { Task { await EventOutbox.shared.flush() } }
                }
        }
    }
}
