import AVFoundation
import XCTest
@testable import CourtsideCamera

final class StabilizationModeTests: XCTestCase {
    func testUsesTheModeWhenSupported() {
        for mode in StabilizationMode.allCases {
            XCTAssertEqual(mode.best { _ in true }, mode.captureMode)
        }
    }

    func testFallsBackToAWeakerMode() {
        XCTAssertEqual(StabilizationMode.cinematicExtended.best { $0 != .cinematicExtended }, .cinematic)
        XCTAssertEqual(StabilizationMode.cinematicExtended.best { $0 == .standard }, .standard)
    }

    func testNeverPicksAStrongerModeThanAskedFor() {
        XCTAssertEqual(StabilizationMode.standard.best { $0 == .cinematic }, .off)
    }

    func testOffWithoutSupport() {
        XCTAssertEqual(StabilizationMode.cinematic.best { _ in false }, .off)
    }
}
