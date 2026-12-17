import XCTest
@testable import CourtsideCamera

@MainActor
final class EventOutboxTests: XCTestCase {
    private var platform: FakePlatform!
    private var file: URL!
    private var match: MatchInProgress!
    /// The club the camera is paired with.
    private let paired = Box("")
    private var club: String {
        get { paired.value }
        set { paired.value = newValue }
    }
    private var keeps = true

    override func setUp() async throws {
        platform = try FakePlatform()
        file = temporaryFolder().appendingPathComponent("outbox.json")
        match = MatchInProgress(defaults: temporaryDefaults())
        club = platform.url
        keeps = true
    }

    override func tearDown() async throws { platform.close() }

    /// A new one with the same file is the app after a restart.
    private func outbox() -> EventOutbox {
        let api = APIService(credentials: { [paired] in
            PairingCredentials(apiUrl: paired.value, token: "token", clubName: "Klubben")
        })
        return EventOutbox(file: file, api: api, match: match, keepsItems: { [unowned self] in keeps })
    }

    func testPressesWithoutANetworkArriveInOrderAfterARestart() async throws {
        platform.isDown = true
        let pressed = Date(timeIntervalSince1970: 1_797_000_000.123)
        var box: EventOutbox? = outbox()
        let first = await box!.send(.clip(team: .own, label: nil), streamId: "s1", id: "c1", at: pressed)
        XCTAssertEqual(first, .queued)
        _ = await box!.send(.pause(.period), streamId: "s1", at: pressed.addingTimeInterval(10))
        _ = await box!.send(.resume, streamId: "s1", at: pressed.addingTimeInterval(600))
        _ = await box!.send(.stop, streamId: "s1")
        _ = await box!.send(.result(home: 61, away: 58), streamId: "s1")
        box = nil

        platform.forget()
        platform.isDown = false
        let restarted = outbox()
        XCTAssertEqual(restarted.items.count, 5)
        let all = await restarted.flush()
        XCTAssertTrue(all)
        XCTAssertEqual(platform.lines(), [
            "POST /api/streams/s1/clip", "PATCH /api/streams/s1/pause", "PATCH /api/streams/s1/resume",
            "DELETE /api/streams/s1", "PUT /api/vod/s1/result",
        ])
        let sent = platform.requests
        XCTAssertEqual(sent[0].json["clientId"] as? String, "c1")
        XCTAssertEqual(sent[0].json["timestamp"] as? String, "2026-12-11T14:40:00.123Z")
        XCTAssertEqual(sent[1].json["type"] as? String, "period")
        XCTAssertEqual(sent[1].json["at"] as? String, "2026-12-11T14:40:10.123Z")
        XCTAssertEqual(sent[4].json["home"] as? Int, 61)
        XCTAssertEqual(outbox().items, [], "nothing is sent twice after the next restart")
    }

    func testStopStaysOnDiskDuringAnotherStart() async throws {
        let box = outbox()
        let pressed = Date().addingTimeInterval(-90)
        platform.isDown = true
        _ = await box.send(.stop, streamId: "old", joinId: "previous", at: pressed)
        platform.isDown = false
        platform.delay = 0.3
        platform.next("DELETE", .refusal(503, "offline"))
        platform.next("POST /api/streams$", .init(json: [
            "id": "new", "name": "L", "rtmpUrl": "r", "hlsUrl": "h", "createdAt": "", "joinId": "fresh"
        ]))
        let api = APIService(credentials: { [paired] in
            PairingCredentials(apiUrl: paired.value, token: "token", clubName: "K")
        })
        let start = LiveStart(api: api, outbox: box, match: match)
        let request = Task { try await start.start(name: "L", opponent: "", team: "", matchId: nil) }
        await eventually("start accepted, no answer yet") { self.platform.lines().contains("POST /api/streams") }
        let saved = try XCTUnwrap(outbox().items.first)
        XCTAssertEqual(saved.streamId, "old")
        XCTAssertEqual(saved.joinId, "previous")
        XCTAssertEqual(saved.at, pressed)
        let info = try await request.value
        XCTAssertEqual(info.joinId, "fresh")
        await eventually("held stop released") { box.items.isEmpty }
        let stop = try XCTUnwrap(platform.requests.last)
        XCTAssertEqual(stop.line, "DELETE /api/streams/old")
        XCTAssertEqual(stop.json["joinId"] as? String, "previous")
        XCTAssertEqual(stop.json["at"] as? String, RecordingManifest.timestamp(pressed))
    }

    func testPausesAreOnDiskBeforeTheNetworkCanAnswer() async throws {
        for type in [PauseType.period, .timeout] {
            let box = outbox()
            platform.delay = 0.2
            let pressed = Date().addingTimeInterval(90)
            let pause = box.enqueue(.pause(type), streamId: "s1", joinId: "first", at: pressed)
            let saved = try XCTUnwrap(outbox().items.first)
            XCTAssertEqual(saved.action, .pause(type))
            XCTAssertEqual(saved.at, pressed)
            XCTAssertEqual(saved.joinId, "first")
            let resume = box.enqueue(.resume, streamId: "s1", joinId: "first")
            _ = await pause.value
            _ = await resume.value
            XCTAssertEqual(platform.lines(), ["PATCH /api/streams/s1/pause", "PATCH /api/streams/s1/resume"])
            XCTAssertEqual(platform.requests.map { $0.json["joinId"] as? String }, ["first", "first"])
            platform.forget()
        }
    }

    func testAnswersForOneItem() async throws {
        let box = outbox()
        let sent = await box.send(.clip(team: .opponent, label: nil), streamId: "s1")
        XCTAssertEqual(sent, .sent(clipTeamName: "Gästerna"))
        platform.next("clip", .init(status: 202, json: ["pending": true, "clientId": "x"]))
        let pending = await box.send(.clip(team: .own, label: nil), streamId: "s1")
        XCTAssertEqual(pending, .pending)
        XCTAssertNil(box.rtmpUrl(for: "s1"))
        _ = await box.send(.resume, streamId: "s1")
        XCTAssertEqual(box.rtmpUrl(for: "s1"), "rtmp://here/again")
    }

    func testARefusalDoesNotBlockWhatFollows() async throws {
        platform.isDown = true
        let box = outbox()
        _ = await box.send(.clip(team: .own, label: nil), streamId: "s1")
        _ = await box.send(.pause(.timeout), streamId: "s1")
        platform.isDown = false
        platform.next("clip", .refusal(410, "deleted"))
        platform.next("pause", .refusal(409, "already_stopped"))
        let outcome = await box.send(.result(home: 1, away: 2), streamId: "s1")
        XCTAssertEqual(outcome, .sent(clipTeamName: "Gästerna"))
        XCTAssertEqual(box.items, [])
    }

    func testAPressTooCloseToAnotherIsNotTriedAgain() async throws {
        let box = outbox()
        platform.next("clip", .refusal(429, "too_fast"))
        let clip = await box.send(.clip(team: .own, label: nil), streamId: "s1")
        XCTAssertEqual(clip, .refused(message: "Nej: too_fast"))
        XCTAssertEqual(box.items, [])
        let pause = await box.send(.pause(.period), streamId: "s1")
        XCTAssertEqual(pause, .sent(clipTeamName: "Gästerna"))
        XCTAssertEqual(platform.lines("clip").count, 1)
    }

    func testWaitsForWhatPasses() async throws {
        for answer in [FakePlatform.Answer.refusal(409, "restreamer_not_ready"), .refusal(408, "timeout"), .refusal(429, "rate_limited"), .refusal(503, "busy")] {
            let box = outbox()
            platform.forget()
            platform.next("resume", answer)
            let outcome = await box.send(.resume, streamId: "s1")
            XCTAssertEqual(outcome, .queued, "\(answer.status)")
            let later = await box.send(.result(home: 1, away: 0), streamId: "s1")
            XCTAssertEqual(later, .sent(clipTeamName: "Gästerna"))
            XCTAssertEqual(platform.lines(), [
                "PATCH /api/streams/s1/resume", "PATCH /api/streams/s1/resume", "PUT /api/vod/s1/result",
            ], "\(answer.status)")
        }
    }

    func testAnAnswerLostOnTheWayCountsAsSent() async throws {
        let box = outbox()
        platform.next("pause", .refusal(409, "already_paused"))
        let pause = await box.send(.pause(.period), streamId: "s1")
        XCTAssertEqual(pause, .sent(clipTeamName: nil))
        platform.next("resume", .refusal(409, "not_paused"))
        let resume = await box.send(.resume, streamId: "s1")
        XCTAssertEqual(resume, .sent(clipTeamName: nil))
        platform.next("DELETE", .refusal(404, "not_found"))
        let stop = await box.send(.stop, streamId: "s1")
        XCTAssertEqual(stop, .sent(clipTeamName: nil))
    }

    func testAClipThePlatformFailsWithLetsTheRestPast() async throws {
        let box = outbox()
        for _ in 0..<4 { platform.next("clip", .refusal(500, "clip_failed")) }
        for _ in 0..<2 { _ = await box.send(.clip(team: .own, label: nil), streamId: "s1", id: "c1") }
        let pause = await box.send(.pause(.period), streamId: "s1")
        XCTAssertEqual(pause, .sent(clipTeamName: "Gästerna"))
        XCTAssertEqual(box.items.map(\.id), ["c1"], "kept, and tried again later")
        await box.flush()
        let all = await box.flush()
        XCTAssertTrue(all)
    }

    func testAStoppedMatchDoesNotStartTheEngineAgain() async throws {
        platform.isDown = true
        let box = outbox()
        _ = await box.send(.resume, streamId: "s1")
        _ = await box.send(.stop, streamId: "s1")
        platform.isDown = false
        platform.next("resume", .refusal(409, "restreamer_not_ready"))
        let all = await box.flush()
        XCTAssertTrue(all)
        XCTAssertEqual(platform.lines("DELETE").count, 1)
    }

    func testAnotherMatchDoesNotHoldUpThisOne() async throws {
        platform.next("old", .refusal(503, "busy"))
        let box = outbox()
        _ = await box.send(.resume, streamId: "old")
        platform.next("old", .refusal(503, "busy"))
        let now = await box.send(.pause(.period), streamId: "new")
        XCTAssertEqual(now, .sent(clipTeamName: "Gästerna"))
    }

    func testNothingIsSentToAnotherClub() async throws {
        platform.isDown = true
        let box = outbox()
        _ = await box.send(.clip(team: .own, label: nil), streamId: "s1")
        platform.isDown = false
        platform.forget()
        let other = try FakePlatform()
        defer { other.close() }
        club = other.url
        await box.flush()
        XCTAssertEqual(platform.lines() + other.lines(), [])
        XCTAssertEqual(box.items.count, 1)
        club = platform.url
        await box.flush()
        XCTAssertEqual(platform.lines(), ["POST /api/streams/s1/clip"])
    }

    func testAnOlderPlatformGetsEachItemOnce() async throws {
        keeps = false
        platform.isDown = true
        let box = outbox()
        guard case .refused = await box.send(.clip(team: .own, label: nil), streamId: "s1") else { return XCTFail() }
        XCTAssertEqual(box.items, [])
        platform.isDown = false
        platform.next("pause", .refusal(409, "already_paused"))
        let pause = await box.send(.pause(.period), streamId: "s1")
        XCTAssertEqual(pause, .refused(message: "Nej: already_paused"))
    }

    func testADamagedFileIsPutAside() async throws {
        try Data("{oj".utf8).write(to: file)
        let box = outbox()
        _ = await box.send(.pause(.period), streamId: "s1")
        XCTAssertEqual(platform.lines().count, 1)
        XCTAssertTrue(FileManager.default.fileExists(atPath: file.path + ".damaged"))
    }

    // MARK: - Fortsätt matchen?

    private func begin(_ session: MatchSession, at date: Date = Date()) { match.begin(session, apiUrl: platform.url, now: date) }

    private func live(_ id: String) -> MatchSession {
        let stream = StreamInfo(
            id: id, name: "Läktaren", rtmpUrl: "r", hlsUrl: "h", createdAt: "", homeTeam: nil, awayTeam: nil, matchId: nil
        )
        return MatchSession(stream: stream, matchId: "m1", cameraName: "Läktaren", team: "Hemmalaget", opponent: "Gästerna")
    }

    func testTheMatchOnDiskFollowsTheButtons() async throws {
        let box = outbox()
        begin(live("s1"))
        _ = await box.send(.pause(.period), streamId: "other")
        XCTAssertNil(match.match?.pauseType)
        _ = await box.send(.pause(.period), streamId: "s1")
        XCTAssertEqual(match.match?.pauseType, .period)
        _ = await box.send(.resume, streamId: "s1")
        XCTAssertNil(match.match?.pauseType)
        platform.isDown = true
        _ = await box.send(.stop, streamId: "s1")
        XCTAssertNil(match.match, "a match that was stopped is not asked about, also without a network")
    }

    func testTheMatchIsThereAfterACrashForTwelveHours() throws {
        let defaults = temporaryDefaults()
        let start = Date()
        MatchInProgress(defaults: defaults).begin(live("s1"), apiUrl: "a", now: start)
        let after = MatchInProgress(defaults: defaults)
        XCTAssertEqual(after.unfinished(apiUrl: "a", now: start.addingTimeInterval(11.9 * 3600))?.title, "Hemmalaget – Gästerna")
        XCTAssertNil(after.unfinished(apiUrl: "a", now: start.addingTimeInterval(12.1 * 3600)))
        XCTAssertNil(after.unfinished(apiUrl: "b", now: start))

        // Going on does not start the twelve hours over.
        var session = live("s2")
        session.isContinuation = true
        after.begin(session, apiUrl: "a", now: start.addingTimeInterval(3600))
        XCTAssertEqual(try XCTUnwrap(after.match?.startedAt).timeIntervalSince(start), 0, accuracy: 0.01)
        after.begin(live("s3"), apiUrl: "a", now: start.addingTimeInterval(7200))
        XCTAssertEqual(try XCTUnwrap(after.match?.startedAt).timeIntervalSince(start), 7200, accuracy: 0.01)
        after.clear()
        XCTAssertNil(MatchInProgress(defaults: defaults).match)
    }

    // MARK: - Result

    func testAResultGoesIntoTheRecordingAndToThePlatform() async throws {
        let store = RecordingStore(root: temporaryFolder())
        let live = try TestRecording.make(in: store, apiUrl: platform.url, streamIds: ["s1"])
        let local = try TestRecording.make(in: store, apiUrl: platform.url, mode: .local)
        _ = await MatchResult.save(matchId: "s1", home: 3, away: 2, outbox: outbox(), store: store)
        let outcome = await MatchResult.save(matchId: local, home: 5, away: 4, outbox: outbox(), store: store)
        XCTAssertEqual(outcome, .sent(clipTeamName: nil))
        XCTAssertEqual(platform.lines(), ["PUT /api/vod/s1/result"])
        XCTAssertEqual(store[live]?.manifest.events.last?.home, 3)
        XCTAssertEqual(store[local]?.manifest.events.last?.away, 4)
    }

    /// One item that cannot be read: the others are written down again at once.
    func testTheItemsThatCouldBeReadSurviveTheNextStart() async throws {
        let file = temporaryFolder().appendingPathComponent("outbox.json")
        let down = APIService(credentials: { PairingCredentials(apiUrl: "http://127.0.0.1:1", token: "t", clubName: "K") })
        func box() -> EventOutbox {
            EventOutbox(file: file, api: down, match: MatchInProgress(defaults: temporaryDefaults()), keepsItems: { true })
        }
        _ = await box().send(.clip(team: nil, label: nil), streamId: "s1", id: "good")
        var saved = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [Any])
        saved.append(["id": "bad"])
        try JSONSerialization.data(withJSONObject: saved).write(to: file)
        XCTAssertEqual(box().items.map(\.id), ["good"])
        // Stopped before anything else changed.
        XCTAssertEqual(box().items.map(\.id), ["good"])
        XCTAssertTrue(FileManager.default.fileExists(atPath: file.appendingPathExtension("damaged").path))
    }
}

extension EventOutboxTests {
    /// Two FFmpeg listeners on consecutive ports, each on /live/pause.
    func testSlowPauseRTMP() async throws {
        guard let value = ProcessInfo.processInfo.environment["PAUSE_RTMP_PORT"], let port = Int(value) else {
            throw XCTSkip("Needs PAUSE_RTMP_PORT")
        }
        for (i, type) in [PauseType.period, .timeout].enumerated() {
            let service = StreamService()
            let box = outbox()
            platform.delay = 5
            await service.mixer.startRunning()
            let camera = SyntheticCamera(mixer: service.mixer, videoDelay: 0.1, width: 640, height: 360)
            await camera.run()
            try await Task.sleep(for: .seconds(0.5))
            await service.start(rtmpUrl: "rtmp://127.0.0.1:\(port + i)/live/pause", streamId: "s1")
            XCTAssertTrue(service.isConnected)
            try await Task.sleep(for: .seconds(3))
            let pressed = Date()
            let delivery = box.enqueue(.pause(type), streamId: "s1", joinId: "alpha", at: pressed)
            await service.pauseStream(type: type)
            XCTAssertTrue(service.isPaused)
            XCTAssertFalse(service.isConnected)
            XCTAssertFalse(box.items.isEmpty)
            XCTAssertLessThan(Date().timeIntervalSince(pressed), 4)
            print("Paused \(type) after \(Date().timeIntervalSince(pressed)) before API response")
            _ = await delivery.value
            XCTAssertTrue(box.items.isEmpty)
            await camera.stop()
            await service.cleanup()
        }
    }
}
