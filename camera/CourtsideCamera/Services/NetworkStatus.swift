import Foundation
import Network

/// Whether the phone has a network, and which kind.
@MainActor
final class NetworkStatus: ObservableObject {
    static let shared = NetworkStatus()

    @Published private(set) var isOnline = true
    /// Wi-Fi or a cable: what "bara wifi" allows.
    @Published private(set) var isWifi = true

    private let monitor = NWPathMonitor()

    private init() {
        monitor.pathUpdateHandler = { path in
            MainActor.assumeIsolated {
                let status = NetworkStatus.shared
                let online = path.status == .satisfied
                let wifi = online && !path.usesInterfaceType(.cellular)
                if status.isOnline != online { status.isOnline = online }
                if status.isWifi != wifi { status.isWifi = wifi }
            }
        }
        monitor.start(queue: .main)
    }
}
