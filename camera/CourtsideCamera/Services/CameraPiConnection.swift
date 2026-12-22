import Foundation
import Combine

/// Reads only the explicitly selected pairing, independently of the video connection.
@MainActor
final class CameraPiConnection: ObservableObject {
    enum Setup { case loading, noPi, storageError, selected }
    @Published private(set) var setup: Setup = .loading
    @Published private(set) var receiver = CameraPiReceiver()

    func run() async {
        let pairing: CameraPiPairing
        do { pairing = try CameraPiPairing() }
        catch { setup = .storageError; return }
        guard let device = pairing.selected else { setup = .noPi; return }
        receiver.select(deviceID: device.deviceID)
        setup = .selected
        let wifi = CameraPiWiFi(pairing: pairing)
        // Avoid requesting Bluetooth access when the selected Pi has no BLE path.
        let ble = device.bluetoothID == nil ? nil : CameraPiBLE(pairing: pairing)
        let paths: [CameraPiReceiver.Transport] = (device.wifiURL == nil ? [] : [.wifi]) + (ble == nil ? [] : [.ble])
        guard !paths.isEmpty else { return }
        var index = 0
        defer { ble?.disconnect(); receiver.disconnected() }
        while !Task.isCancelled {
            let path = paths[index]
            receiver.use(path)
            do {
                let reading: CameraPiWiFi.Reading
                switch path {
                case .wifi: reading = try await wifi.read()
                case .ble:
                    guard let ble else { return }
                    reading = try await withTaskCancellationHandler {
                        try await withCheckedThrowingContinuation { continuation in
                            ble.read { continuation.resume(with: $0) }
                        }
                    } onCancel: {
                        Task { @MainActor in ble.disconnect() }
                    }
                }
                try Task.checkCancellation()
                if !receiver.receive(reading, via: path) { throw CameraPiPairingError.invalidResponse }
            } catch {
                if Task.isCancelled { break }
                receiver.disconnected()
                index = (index + 1) % paths.count
            }
            do { try await Task.sleep(nanoseconds: 300_000_000) }
            catch { break }
        }
    }

    var label: String {
        switch setup {
        case .loading: return "Pi: ansluter"
        case .noPi: return "Ingen Pi vald"
        case .storageError: return "Pi: kunde inte läsa parkoppling"
        case .selected:
            switch receiver.status(at: ProcessInfo.processInfo.systemUptime) {
            case .disconnected: return "Pi: kontakt saknas"
            case .unsynced: return "Pi: osäker synk"
            case .readingError: return "Pi: avläsningsfel"
            case .connected: return "Pi: ansluten"
            }
        }
    }
}
