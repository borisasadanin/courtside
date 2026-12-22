import XCTest
@testable import CourtsideCamera

final class CameraPiReceiverTests: XCTestCase {
    private func reading(_ id: Int, epoch: String = "boot", home: String = "{\"value\":0,\"sinceMs\":0}", sent: Double = 10) throws -> CameraPiWiFi.Reading {
        let json = """
        {"version":1,"nonce":"n","deviceId":"pi","timebaseId":"\(epoch)","sampleId":\(id),"sampleTimeMs":1000,"replyTimeMs":1000,"home":\(home),"away":{"value":1,"sinceMs":0},"period":null,"clock":{"hundredths":0,"direction":0,"step":1,"sinceMs":0}}
        """
        return .init(sample: try JSONDecoder().decode(CameraPiSample.self, from: Data(json.utf8)), sent: sent, received: sent + 0.02)
    }
    func testSwitchDedupAndRestart() throws {
        var receiver = CameraPiReceiver()
        receiver.select(deviceID: "pi")
        receiver.use(.wifi)
        XCTAssertTrue(receiver.receive(try reading(2), via: .wifi))
        XCTAssertEqual(receiver.status(at: 10.03), .connected)
        receiver.use(.ble)
        XCTAssertEqual(receiver.status(at: 10.03), .disconnected)
        XCTAssertTrue(receiver.receive(try reading(1, sent: 11), via: .ble))
        XCTAssertEqual(receiver.latest?.sampleId, 2)
        XCTAssertEqual(receiver.status(at: 11.03), .connected)
        XCTAssertTrue(receiver.receive(try reading(0, epoch: "new", home: "null", sent: 12), via: .ble))
        XCTAssertEqual(receiver.status(at: 12.03), .readingError)
        XCTAssertFalse(receiver.receive(try reading(3, sent: 13), via: .ble))
        XCTAssertEqual(receiver.status(at: 13.03), .unsynced)
        receiver.disconnected()
        XCTAssertEqual(receiver.status(at: 13.03), .disconnected)
    }
}
