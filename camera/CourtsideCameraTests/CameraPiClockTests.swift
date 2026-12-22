import XCTest
@testable import CourtsideCamera

final class CameraPiClockTests: XCTestCase {
    private func sample(_ sent: Double, _ received: Double, _ pi: Double, epoch: String = "boot", transport: String = "wifi") -> CameraPiClock.Measurement {
        .init(deviceID: "pi", timebaseID: epoch, transport: transport, sent: sent, received: received, piReply: pi)
    }

    func testStoppedGameClockDoesNotStopMonotonicMapping() throws {
        var clock = CameraPiClock()
        clock.select(deviceID: "pi", timebaseID: "boot", transport: "wifi")
        XCTAssertTrue(clock.add(sample(10, 10.02, 100)))
        let first = try XCTUnwrap(clock.map(piTime: 100, at: 10.02))
        let next = try XCTUnwrap(clock.map(piTime: 100.2, at: 10.22))
        XCTAssertEqual(next.cameraTime - first.cameraTime, 0.2, accuracy: 0.000001)
    }

    func testDelayFreshnessAndDrift() throws {
        var clock = CameraPiClock()
        clock.select(deviceID: "pi", timebaseID: "boot", transport: "wifi")
        XCTAssertTrue(clock.add(sample(1, 1.2, 10)))
        XCTAssertNil(clock.map(piTime: 10, at: 1.2))
        XCTAssertTrue(clock.add(sample(2, 2.02, 11)))
        let initial = try XCTUnwrap(clock.map(piTime: 11, at: 2.02))
        let later = try XCTUnwrap(clock.map(piTime: 11, at: 2.9))
        XCTAssertGreaterThan(later.uncertainty, initial.uncertainty)
        XCTAssertNil(clock.map(piTime: 11, at: 3.02))
        XCTAssertFalse(clock.add(sample(1, 1.5, 10)))
    }

    func testRestartAndTransportChangeRequireNewMeasurement() {
        var clock = CameraPiClock()
        clock.select(deviceID: "pi", timebaseID: "boot", transport: "wifi")
        XCTAssertTrue(clock.add(sample(1, 1.01, 10)))
        clock.select(deviceID: "pi", timebaseID: "boot2", transport: "wifi")
        XCTAssertNil(clock.map(piTime: 0, at: 1.02))
        XCTAssertFalse(clock.add(sample(1.02, 1.03, 10)))
        XCTAssertTrue(clock.add(sample(1.02, 1.03, 0, epoch: "boot2")))
        XCTAssertNotNil(clock.map(piTime: 0, at: 1.03))
        clock.select(deviceID: "pi", timebaseID: "boot2", transport: "ble")
        XCTAssertNil(clock.map(piTime: 0, at: 1.03))
    }
}
