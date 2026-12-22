import XCTest
import CryptoKit
@testable import CourtsideCamera

private final class WiFiStorage: CameraPiPairingStorage {
    var data: Data?
    func read() throws -> Data? { data }
    func write(_ data: Data) throws { self.data = data }
}

final class CameraPiWiFiTests: XCTestCase {
    func testSignedFixtureAndFailure() async throws {
        let key = Curve25519.Signing.PrivateKey()
        let pairing = try CameraPiPairing(storage: WiFiStorage())
        try pairing.remember(CameraPiDevice(deviceID: "test-board", name: "Test", publicKey: key.publicKey.rawRepresentation, wifiURL: URL(string: "https://pi.example"), bluetoothID: nil, credential: nil))
        try pairing.select("test-board")
        let client = CameraPiWiFi(pairing: pairing) { request in
            XCTAssertEqual(request.url?.absoluteString, "https://pi.example/api/camera/v1/sample")
            let body = try XCTUnwrap(request.httpBody)
            let nonce = try XCTUnwrap((JSONSerialization.jsonObject(with: body) as? [String: String])?["nonce"])
            let payload = try JSONSerialization.data(withJSONObject: ["version": 1, "nonce": nonce, "deviceId": "test-board", "timebaseId": "boot", "sampleId": 351, "sampleTimeMs": 71200, "replyTimeMs": 71240, "home": NSNull(), "away": ["value": 8, "sinceMs": 70500], "period": NSNull(), "clock": NSNull()])
            let signature = try key.signature(for: payload)
            let data = try JSONSerialization.data(withJSONObject: ["payload": payload.base64EncodedString(), "signature": signature.base64EncodedString()])
            return (data, HTTPURLResponse(url: try XCTUnwrap(request.url), statusCode: 200, httpVersion: nil, headerFields: nil)!)
        }
        let reading = try await client.read()
        XCTAssertEqual(reading.sample.sampleId, 351)
        XCTAssertNil(reading.sample.home)
        XCTAssertEqual(reading.sample.away?.value, 8)
        let failure = CameraPiWiFi(pairing: pairing) { request in
            (Data(), HTTPURLResponse(url: request.url!, statusCode: 302, httpVersion: nil, headerFields: nil)!)
        }
        do { _ = try await failure.read(); XCTFail("redirect accepted") } catch { }
    }
}
