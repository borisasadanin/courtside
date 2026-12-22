import XCTest
import CryptoKit
@testable import CourtsideCamera

private final class MemoryPiStorage: CameraPiPairingStorage {
    var data: Data?
    func read() throws -> Data? { data }
    func write(_ data: Data) throws { self.data = data }
}

final class CameraPiPairingTests: XCTestCase {
    func testSelectionPersistenceForgetAndSignedResponse() throws {
        let storage = MemoryPiStorage()
        let key = Curve25519.Signing.PrivateKey()
        let other = Curve25519.Signing.PrivateKey()
        func device(_ id: String, _ publicKey: Data) -> CameraPiDevice {
            CameraPiDevice(deviceID: id, name: id, publicKey: publicKey, wifiURL: nil, bluetoothID: nil, credential: nil)
        }
        let store = try CameraPiPairing(storage: storage)
        try store.remember(device("one", key.publicKey.rawRepresentation))
        try store.remember(device("two", other.publicKey.rawRepresentation))
        XCTAssertNil(store.selected)
        try store.select("one")
        let payload = Data(#"{"version":1,"nonce":"challenge","deviceId":"one","timebaseId":"boot"}"#.utf8)
        let signature = try key.signature(for: payload)
        XCTAssertEqual(try store.verify(payload: payload, signature: signature, nonce: "challenge"), payload)
        XCTAssertThrowsError(try store.verify(payload: payload, signature: signature, nonce: "wrong"))
        try store.select("two")
        XCTAssertThrowsError(try store.verify(payload: payload, signature: signature, nonce: "challenge"))
        XCTAssertEqual(try CameraPiPairing(storage: storage).selected?.deviceID, "two")
        try store.forget("two")
        XCTAssertNil(store.selected)
        XCTAssertThrowsError(try store.select("two"))
        XCTAssertThrowsError(try store.select("unknown"))
        XCTAssertThrowsError(try store.verify(payload: payload, signature: signature, nonce: "challenge"))
    }
}
