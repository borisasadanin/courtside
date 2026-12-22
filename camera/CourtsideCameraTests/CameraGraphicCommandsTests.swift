import XCTest
@testable import CourtsideCamera

@MainActor final class CameraGraphicCommandsTests: XCTestCase {
    func testExpirationAndCloseUseOriginalTarget() async {
        var clock: TimeInterval = 10
        var events: [CameraGraphicEvent] = []
        let commands = CameraGraphicCommands(matchId: "m", cameraId: "c", now: { clock }, matchTime: { 12000 }) {
            events.append($0)
            return .init(id: $0.id, endsAtMs: $0.durationMs.map { 12000 + $0 })
        }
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

    func testConfirmationUsesServerEndAndElapsedLocalTime() async {
        var clock: TimeInterval = 10
        let commands = CameraGraphicCommands(matchId: "m", cameraId: "c", now: { clock }, matchTime: { 12000 }) { event in
            clock += 1
            return .init(id: event.id, endsAtMs: 14500)
        }
        await commands.show(.panel, seconds: 8)
        XCTAssertEqual(commands.remainingSeconds, 2)
        commands.reset()
        let late = CameraGraphicCommands(matchId: "m", cameraId: "c", now: { clock }, matchTime: { 12000 }) { event in
            clock += 7
            return .init(id: event.id, endsAtMs: 17000)
        }
        await late.show(.scoreboard, seconds: 5)
        XCTAssertNil(late.activeID)
        XCTAssertFalse(late.pending)
    }

    func testLostCloseLeavesOnlyTheOriginalDeadlineAndDoesNotQueue() async {
        var clock: TimeInterval = 1
        var calls: [CameraGraphicEvent] = []
        let commands = CameraGraphicCommands(matchId: "m", cameraId: "c", timebaseId: "epoch",
            now: { clock }, matchTime: { 1000 }) { event in
                calls.append(event)
                if event.type == "close" { throw URLError(.notConnectedToInternet) }
                return .init(id: event.id, endsAtMs: 6000)
            }
        await commands.show(.panel, seconds: 5)
        let id = commands.activeID
        await commands.close()
        XCTAssertEqual(commands.activeID, id)
        XCTAssertEqual(calls.map(\.timebaseId), ["epoch", "epoch"])
        clock = 6
        commands.refresh()
        XCTAssertNil(commands.activeID)
        XCTAssertEqual(calls.map(\.type), ["show-panel", "close"])
    }
}
