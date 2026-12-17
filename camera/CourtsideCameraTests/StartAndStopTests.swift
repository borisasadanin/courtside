import XCTest
@testable import CourtsideCamera

/// A start and a stop that overtake each other on a slow network must never end
/// the broadcast the photographer is filming.
@MainActor
final class StartAndStopTests: XCTestCase {
    private var platform: FakePlatform!

    override func setUp() async throws { platform = try FakePlatform() }
    override func tearDown() async throws { platform.close() }

    private var api: APIService {
        APIService(credentials: { [url = platform.url] in PairingCredentials(apiUrl: url, token: "token", clubName: "K") })
    }

    private func live(patience: Double) -> (LiveStart, EventOutbox, MatchInProgress) {
        let match = MatchInProgress(defaults: temporaryDefaults())
        let outbox = EventOutbox(
            file: temporaryFolder().appendingPathComponent("outbox.json"), api: api, match: match, keepsItems: { true }
        )
        return (LiveStart(api: api, outbox: outbox, match: match, patience: patience), outbox, match)
    }

    private func answer(_ id: String) -> FakePlatform.Answer {
        .init(json: ["id": id, "name": "L", "rtmpUrl": "r", "hlsUrl": "h", "createdAt": ""])
    }

    private func wait(_ seconds: Double) async { try? await Task.sleep(for: .seconds(seconds)) }

    // MARK: - A

    /// Given up, started again, and the platform gives the same broadcast both times.
    func testAnAnswerGivenUpNeverStopsTheBroadcastInUse() async throws {
        let (start, _, match) = live(patience: 0.2)
        platform.delay = 2
        platform.next("POST /api/streams$", answer("s1"))
        _ = try? await start.start(name: "L", opponent: "", team: "", matchId: nil)
        start.giveUp()
        platform.delay = 0
        platform.next("POST /api/streams$", answer("s1"))
        let info = try await start.start(name: "L", opponent: "", team: "", matchId: nil)
        match.begin(.test(streamId: info.id), apiUrl: platform.url)
        await wait(2.5)
        XCTAssertEqual(platform.lines("DELETE"), [])
        XCTAssertEqual(match.match?.streamId, "s1")
    }

    /// The late answer comes while the next start still waits for its own.
    func testAStopWaitsForTheStartsThatMayGiveTheSameBroadcast() async throws {
        let (start, _, _) = live(patience: 2)
        platform.delay = 3
        platform.next("POST /api/streams$", answer("s1"))
        _ = try? await start.start(name: "L", opponent: "", team: "", matchId: nil)
        start.giveUp()
        // Answered after the late answer to the first.
        platform.delay = 1.6
        platform.next("POST /api/streams$", answer("s1"))
        let again = Task { try await start.start(name: "L", opponent: "", team: "", matchId: nil) }
        await wait(1.3)
        XCTAssertEqual(platform.lines("DELETE"), [], "not while another start may give it back")
        let info = try await again.value
        XCTAssertEqual(info.id, "s1")
        await wait(1)
        XCTAssertEqual(platform.lines("DELETE"), [], "it was given back: it is the broadcast now")
    }

    /// The camera films the match, started some other way than through `start`.
    func testTheMatchBeingFilmedIsNeverStopped() async throws {
        let (start, _, match) = live(patience: 0.2)
        platform.delay = 1
        platform.next("POST /api/streams$", answer("s1"))
        _ = try? await start.start(name: "L", opponent: "", team: "", matchId: nil)
        match.begin(.test(streamId: "s1"), apiUrl: platform.url)
        start.giveUp()
        await wait(1.5)
        XCTAssertEqual(platform.lines("DELETE"), [])
    }

    func testAbandoningATimedOutRejoinStopsTheNewJoin() async throws {
        let (start, box, match) = live(patience: 0.1)
        var session = MatchSession.test(streamId: "s1")
        session.stream?.joinId = "old"
        match.begin(session, apiUrl: platform.url)
        let previous = try XCTUnwrap(match.match)
        platform.delay = 0.4
        platform.next("POST /api/streams$", .init(json: [
            "id": "s1", "joinId": "new", "name": "L", "rtmpUrl": "r", "hlsUrl": "h", "createdAt": "",
        ]))
        _ = try? await start.start(name: "L", opponent: "", team: "", matchId: nil, resumeStreamId: "s1")
        await wait(0.7)
        platform.delay = 0
        match.leaveBroadcast()
        start.giveUp(recovering: previous)
        await box.flush()
        XCTAssertTrue(platform.requests.contains { $0.method == "DELETE" && $0.json["joinId"] as? String == "new" })
        XCTAssertNil(match.match?.streamId)
        XCTAssertNotNil(match.match)
    }

    // MARK: - B

    /// A stop still waiting in the outbox when the same match is started again.
    func testAnOlderStopNeverEndsANewStart() async throws {
        let (start, outbox, _) = live(patience: 10)
        platform.delay = 3
        for i in 0..<2 { Task { _ = await outbox.send(.clip(team: nil, label: nil), streamId: "s1", id: "clip\(i)") }; await wait(0.02) }
        Task { _ = await outbox.send(.stop, streamId: "s1") }
        Task { _ = await outbox.send(.stop, streamId: "s0") }
        await wait(0.2)
        platform.next("POST /api/streams$", answer("s1"))
        let began = Date()
        let info = try await start.start(name: "L", opponent: "", team: "", matchId: nil)
        XCTAssertEqual(info.id, "s1")
        XCTAssertLessThan(Date().timeIntervalSince(began), 9.5, "the time limit holds")
        await eventually("den andra stoppas", within: 15) { self.platform.lines().contains("DELETE /api/streams/s0") }
        await wait(1)
        XCTAssertFalse(platform.lines().contains("DELETE /api/streams/s1"), "\(platform.lines())")
        XCTAssertEqual(platform.lines("/clip").count, 2, "what was pressed before still arrives")
        XCTAssertFalse(outbox.items.contains { $0.action == .stop })
    }

    /// The start fails: the stops that were held back go after all, with their own time.
    func testStopsHeldBackGoWhenTheStartFails() async throws {
        let (start, outbox, _) = live(patience: 3)
        platform.isDown = true
        let pressed = Date().addingTimeInterval(-60)
        _ = await outbox.send(.stop, streamId: "s1", at: pressed)
        _ = try? await start.start(name: "L", opponent: "", team: "", matchId: nil)
        platform.isDown = false
        await outbox.flush()
        let stop = try XCTUnwrap(platform.requests.first { $0.method == "DELETE" })
        XCTAssertEqual(stop.path, "/api/streams/s1")
        XCTAssertEqual(stop.json["at"] as? String, RecordingManifest.timestamp(pressed), "the platform ignores one from before a later start")
    }

    // MARK: - C

    /// "Matchen är slut" while "Fortsätt" waits for what was pressed before.
    func testNothingIsStartedAfterItWasGivenUp() async throws {
        let (start, outbox, _) = live(patience: 10)
        platform.delay = 1
        Task { _ = await outbox.send(.clip(team: nil, label: nil), streamId: "s1", id: "c") }
        await wait(0.1)
        platform.next("POST /api/streams$", answer("s-new"))
        let resume = Task { try await start.start(name: "L", opponent: "", team: "", matchId: nil, resumeStreamId: "s1") }
        await wait(0.2)
        start.giveUp()
        Task { _ = await outbox.send(.stop, streamId: "s1") }
        let given = await resume.result
        XCTAssertThrowsError(try given.get())
        await eventually("stoppad") { self.platform.lines().contains("DELETE /api/streams/s1") }
        await wait(1.5)
        XCTAssertEqual(platform.lines("POST /api/streams").filter { !$0.contains("clip") }, [])
    }
}
