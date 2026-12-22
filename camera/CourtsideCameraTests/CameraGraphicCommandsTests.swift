import XCTest
@testable import CourtsideCamera

@MainActor final class CameraGraphicCommandsTests: XCTestCase {
    func testExpirationAndCloseUseOriginalTarget() async {
        var clock: TimeInterval = 10
        var events: [CameraGraphicEvent] = []
        let commands = CameraGraphicCommands(matchId: "m", cameraId: "c", now: { clock }, matchTime: { 12000 }) { events.append($0) }
        await commands.show(.panel, seconds: 5)
        XCTAssertEqual(commands.remainingSeconds, 5)
        let id = commands.activeID
        clock = 12
        commands.refresh()
        XCTAssertEqual(commands.remainingSeconds, 3)
        await commands.close()
        XCTAssertNil(commands.activeID)
        XCTAssertEqual(events.last?.targetId, id)
        await commands.show(.scoreboard, seconds: 2)
        clock = 14
        commands.refresh()
        XCTAssertNil(commands.activeID)
    }

    func testRejectedShowDoesNotBecomeActive() async {
        struct Rejected: Error {}
        let commands = CameraGraphicCommands(matchId: "m", cameraId: "c", matchTime: { 0 }) { _ in throw Rejected() }
        await commands.show(.panel, seconds: 5)
        XCTAssertNil(commands.activeID)
        XCTAssertFalse(commands.pending)
    }
}
