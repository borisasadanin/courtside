import XCTest
@testable import CourtsideCamera

final class CameraGraphicTimingTests: XCTestCase {
    func testVerifiedEpochMapsFramePointsAndExpires() throws {
        let sample = try JSONDecoder().decode(CameraPiSample.self, from: Data("""
            {"version":1,"nonce":"fixture","deviceId":"board","timebaseId":"epoch","sampleId":1,
            "sampleTimeMs":100000,"replyTimeMs":100010,"home":{"value":0,"sinceMs":99900},
            "away":{"value":8,"sinceMs":99500},"period":{"value":2,"sinceMs":99500},
            "clock":{"hundredths":5950,"direction":0,"step":1,"sinceMs":99900}}
            """.utf8))
        var receiver = CameraPiReceiver()
        receiver.select(deviceID: "board")
        receiver.use(.wifi)
        XCTAssertTrue(receiver.receive(.init(sample: sample, sent: 50, received: 50.02), via: .wifi))
        let authority = CameraGraphicAuthority(matchId: "match", cameraId: "camera", piId: "board",
            timebaseId: "epoch", originSampleTimeMs: 99000, controlling: true, timeMappingAvailable: true)
        let timing = try XCTUnwrap(CameraGraphicTiming(authority: authority, receiver: receiver, now: 50.02))
        let capture = CameraGraphicCapture()
        capture.update(timing)
        let (payload, frame) = capture.metadata(for: 50.1, now: 50.12)
        XCTAssertEqual(payload.home?.value, 0)
        XCTAssertEqual(payload.clock?.direction, 0)
        XCTAssertEqual(frame?.matchTimeMs, 1100)
        XCTAssertNil(capture.frame(at: 50.12), "Encoded metadata alone does not enable a command")
        XCTAssertTrue(capture.forwarded(frame))
        XCTAssertEqual(capture.frame(at: 50.12), frame)
        XCTAssertEqual(capture.firstFrame, frame)
        XCTAssertNil(capture.frame(at: 51.13))
        capture.update(nil)
        XCTAssertNil(capture.firstFrame)
        XCTAssertFalse(capture.metadata(for: 51, now: 51).0.synced)
        let wrongEpoch = CameraGraphicAuthority(matchId: "match", cameraId: "camera", piId: "board",
            timebaseId: "restarted", originSampleTimeMs: 99000, controlling: true, timeMappingAvailable: true)
        XCTAssertNil(CameraGraphicTiming(authority: wrongEpoch, receiver: receiver, now: 50.02))
    }
}
