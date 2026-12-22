import Foundation
import Combine

struct CameraGraphicAuthority: Decodable, Equatable {
    let matchId: String
    let cameraId: String
    let piId: String
    let timebaseId: String?
    let originSampleTimeMs: Int64?
    let controlling: Bool
    let timeMappingAvailable: Bool?
}

/// Reads only the explicitly selected pairing, independently of the video connection.
@MainActor
final class CameraPiConnection: ObservableObject {
    enum Setup { case loading, noPi, storageError, selected }
    @Published private(set) var setup: Setup = .loading
    @Published private(set) var receiver = CameraPiReceiver()
    @Published private(set) var authority: CameraGraphicAuthority?
    private var runID = UUID()

    func run(stream: StreamInfo? = nil, api: APIService = .shared) async {
        let id = UUID()
        runID = id
        authority = nil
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
        var nextClaim: TimeInterval = 0
        var nonce: String?
        var authorityTask: Task<Void, Never>?
        defer {
            authorityTask?.cancel()
            ble?.disconnect()
            if runID == id { receiver.disconnected() }
        }
        while !Task.isCancelled && runID == id {
            let path = paths[index]
            receiver.use(path)
            do {
                let challenge = nonce
                nonce = nil
                let reading = try await read(path, wifi: wifi, ble: ble, challenge: challenge)
                try Task.checkCancellation()
                guard runID == id else { break }
                if !receiver.receive(reading, via: path) { throw CameraPiPairingError.invalidResponse }
                if let authority, authority.timebaseId != reading.sample.timebaseId { self.authority = nil }
                if let stream, stream.cameraControlled == true, let club = api.apiUrl {
                    if let challenge, let payload = reading.payload, let signature = reading.signature {
                        authorityTask = Task {
                            let role = try? await submitProof(stream: stream, piID: device.deviceID, api: api, club: club,
                                                              nonce: challenge, payload: payload, signature: signature)
                            if !Task.isCancelled, runID == id { authority = role }
                        }
                    } else if ProcessInfo.processInfo.systemUptime >= nextClaim {
                        nextClaim = ProcessInfo.processInfo.systemUptime + 15
                        authorityTask = Task {
                            let value = try? await requestChallenge(stream: stream, piID: device.deviceID, api: api, club: club)
                            if !Task.isCancelled, runID == id { nonce = value }
                        }
                    }
                }
            } catch {
                if Task.isCancelled { break }
                receiver.disconnected()
                index = (index + 1) % paths.count
            }
            do { try await Task.sleep(nanoseconds: 300_000_000) }
            catch { break }
        }
    }

    private func read(_ path: CameraPiReceiver.Transport, wifi: CameraPiWiFi, ble: CameraPiBLE?, challenge: String? = nil) async throws -> CameraPiWiFi.Reading {
        if path == .wifi { return try await wifi.read(challenge: challenge) }
        guard let ble else { throw CameraPiBLE.Failure.unavailable }
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                ble.read(challenge: challenge) { continuation.resume(with: $0) }
            }
        } onCancel: {
            Task { @MainActor in ble.disconnect() }
        }
    }

    private func requestChallenge(stream: StreamInfo, piID: String, api: APIService, club: String) async throws -> String {
        struct Challenge: Decodable { let nonce: String }
        let requested = try await api.call("POST", "/api/streams/\(stream.id)/ograf/challenge",
                                           body: JSONEncoder().encode(["piId": piID]), to: club, timeout: 5)
        guard requested.status == 200 else { throw APIService.refusal(requested.data, requested.status) }
        return try JSONDecoder().decode(Challenge.self, from: requested.data).nonce
    }

    private func submitProof(stream: StreamInfo, piID: String, api: APIService, club: String,
                             nonce: String, payload: Data, signature: Data) async throws -> CameraGraphicAuthority {
        let body = try JSONEncoder().encode(["piId": piID, "nonce": nonce, "payload": payload.base64EncodedString(),
                                            "signature": signature.base64EncodedString()])
        let result = try await api.call("POST", "/api/streams/\(stream.id)/ograf/authority", body: body, to: club, timeout: 5)
        guard result.status == 200 else { throw APIService.refusal(result.data, result.status) }
        let grant = try JSONDecoder().decode(CameraGraphicAuthority.self, from: result.data)
        guard grant.matchId == stream.matchId else { throw APIError.invalidResponse }
        return grant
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
            case .connected:
                if let sample = receiver.latest {
                    if sample.home == nil || sample.away == nil { return "Pi: osäker ställning" }
                    if sample.clock == nil { return "Pi: klockan kan inte läsas" }
                }
                if let authority { return authority.controlling ? "Pi: huvudfotograf" : "Pi: endast avläsning" }
                return "Pi: ansluten"
            }
        }
    }
}
