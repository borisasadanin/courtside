import Foundation
import Security
import CryptoKit

/// Provisioned by an explicit pairing flow; discovery alone must never create one.
struct CameraPiDevice: Codable, Equatable {
    let deviceID: String
    let name: String
    let publicKey: Data
    let wifiURL: URL?
    let bluetoothID: String?
    let credential: String?
}

struct CameraPiPairingState: Codable {
    var devices: [CameraPiDevice] = []
    var selectedID: String?
}

protocol CameraPiPairingStorage {
    func read() throws -> Data?
    func write(_ data: Data) throws
}

enum CameraPiPairingError: Error {
    case keychain(OSStatus), invalidDevice, unknownDevice, invalidResponse
}

/// One device-local item keeps credentials and the selection in the Keychain.
struct CameraPiKeychain: CameraPiPairingStorage {
    private var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: "se.courtside.camera.pi",
         kSecAttrAccount as String: "pairings"]
    }
    func read() throws -> Data? {
        var q = query
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(q as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = result as? Data else { throw CameraPiPairingError.keychain(status) }
        return data
    }
    func write(_ data: Data) throws {
        let status = SecItemUpdate(query as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        if status == errSecItemNotFound {
            var q = query
            q[kSecValueData as String] = data
            q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            let added = SecItemAdd(q as CFDictionary, nil)
            guard added == errSecSuccess else { throw CameraPiPairingError.keychain(added) }
        } else if status != errSecSuccess { throw CameraPiPairingError.keychain(status) }
    }
}

final class CameraPiPairing {
    private let storage: CameraPiPairingStorage
    private(set) var state: CameraPiPairingState
    init(storage: CameraPiPairingStorage = CameraPiKeychain()) throws {
        self.storage = storage
        if let data = try storage.read() { state = try JSONDecoder().decode(CameraPiPairingState.self, from: data) }
        else { state = CameraPiPairingState() }
    }
    /// Versioned public provisioning data. Credentials are never accepted from QR.
    static func parseQR(_ payload: String) throws -> CameraPiDevice {
        struct Code: Decodable {
            let version: Int
            let deviceID: String
            let name: String
            let publicKey: Data
            let wifiURL: URL
        }
        guard let data = payload.data(using: .utf8), data.count <= 4096,
              let code = try? JSONDecoder().decode(Code.self, from: data), code.version == 1,
              !code.deviceID.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              !code.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              code.wifiURL.scheme?.lowercased() == "https", code.wifiURL.host != nil,
              code.wifiURL.user == nil, code.wifiURL.password == nil,
              code.wifiURL.query == nil, code.wifiURL.fragment == nil,
              (try? Curve25519.Signing.PublicKey(rawRepresentation: code.publicKey)) != nil else {
            throw CameraPiPairingError.invalidDevice
        }
        return CameraPiDevice(deviceID: code.deviceID, name: code.name, publicKey: code.publicKey,
                              wifiURL: code.wifiURL, bluetoothID: nil, credential: nil)
    }
    var selected: CameraPiDevice? { state.devices.first { $0.deviceID == state.selectedID } }
    private func save(_ next: CameraPiPairingState) throws {
        try storage.write(JSONEncoder().encode(next))
        state = next
    }
    func remember(_ device: CameraPiDevice) throws {
        guard !device.deviceID.isEmpty, !device.name.isEmpty,
              (try? Curve25519.Signing.PublicKey(rawRepresentation: device.publicKey)) != nil,
              device.wifiURL == nil || (device.wifiURL?.scheme == "https" && device.wifiURL?.host != nil) else {
            throw CameraPiPairingError.invalidDevice
        }
        var next = state
        // Replacing a trusted identity requires forgetting it first.
        if let existing = next.devices.first(where: { $0.deviceID == device.deviceID }), existing.publicKey != device.publicKey {
            throw CameraPiPairingError.invalidDevice
        }
        next.devices.removeAll { $0.deviceID == device.deviceID }
        next.devices.append(device)
        try save(next)
    }
    func select(_ id: String?) throws {
        guard id == nil || state.devices.contains(where: { $0.deviceID == id }) else { throw CameraPiPairingError.unknownDevice }
        var next = state
        next.selectedID = id
        try save(next)
    }
    func forget(_ id: String) throws {
        guard state.devices.contains(where: { $0.deviceID == id }) else { throw CameraPiPairingError.unknownDevice }
        var next = state
        next.devices.removeAll { $0.deviceID == id }
        if next.selectedID == id { next.selectedID = nil }
        try save(next)
    }
    /// Returns the original signed bytes only after checking identity and challenge.
    func verify(payload: Data, signature: Data, nonce: String) throws -> Data {
        struct Header: Decodable { let version: Int; let nonce: String; let deviceId: String; let timebaseId: String }
        guard let device = selected, !nonce.isEmpty,
              let key = try? Curve25519.Signing.PublicKey(rawRepresentation: device.publicKey),
              key.isValidSignature(signature, for: payload),
              let header = try? JSONDecoder().decode(Header.self, from: payload),
              header.version == 1, header.nonce == nonce, header.deviceId == device.deviceID,
              !header.timebaseId.isEmpty else { throw CameraPiPairingError.invalidResponse }
        return payload
    }
}
