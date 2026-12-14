import XCTest
@testable import CourtsideCamera

/// What the photographer meets when the network or the platform is slow or wrong.
@MainActor
final class BadNetworkTests: XCTestCase {
    private var platform: FakePlatform!
    private var store: RecordingStore!

    override func setUp() async throws {
        platform = try FakePlatform()
        store = RecordingStore(root: temporaryFolder())
    }

    override func tearDown() async throws { platform.close() }

    private var api: APIService {
        APIService(credentials: { [url = platform.url] in PairingCredentials(apiUrl: url, token: "token", clubName: "K") })
    }

    private func uploader() -> RecordingUploader {
        RecordingUploader(
            store: store, api: api, reminders: UploadReminders(center: FakeReminderCenter()), isSupported: { true },
            allowsCellular: { true }, configuration: .ephemeral, backoff: [0.4, 0.8],
            inProgress: MatchInProgress(defaults: temporaryDefaults())
        )
    }

    // MARK: - 6. Starting a broadcast

    private func live(patience: Double) -> (LiveStart, EventOutbox) {
        let outbox = EventOutbox(
            file: temporaryFolder().appendingPathComponent("outbox.json"), api: api,
            match: MatchInProgress(defaults: temporaryDefaults()), keepsItems: { true }
        )
        return (LiveStart(api: api, outbox: outbox, patience: patience), outbox)
    }

    private func answer(_ id: String) -> FakePlatform.Answer {
        .init(json: ["id": id, "name": "L", "rtmpUrl": "r", "hlsUrl": "h", "createdAt": ""])
    }

    /// The answer comes when nobody waits for it any more.
    func testABroadcastThatStartedAfterAllIsStopped() async throws {
        let (start, _) = live(patience: 0.2)
        platform.delay = 1
        platform.next("POST /api/streams", answer("s1"))
        let began = Date()
        do {
            _ = try await start.start(name: "L", opponent: "", team: "", matchId: nil)
            XCTFail("too slow")
        } catch {
            XCTAssertTrue(error is LiveStart.Failure)
        }
        XCTAssertLessThan(Date().timeIntervalSince(began), 0.9)
        start.giveUp()
        await eventually("stoppad") { self.platform.lines().contains("DELETE /api/streams/s1") }
    }

    /// "Spela in utan att sända" pressed while it was being started, or after a late answer.
    func testGivingUpBeforeAndAfterTheAnswer() async throws {
        let (start, _) = live(patience: 5)
        platform.delay = 0.4
        platform.next("POST /api/streams", answer("s2"))
        let waiting = Task { try await start.start(name: "L", opponent: "", team: "", matchId: nil) }
        await eventually("frågad") { !self.platform.lines("/api/streams").isEmpty }
        start.giveUp()
        let given = await waiting.result
        XCTAssertThrowsError(try given.get())
        await eventually("stoppad") { self.platform.lines().contains("DELETE /api/streams/s2") }

        let (impatient, _) = live(patience: 0.1)
        platform.next("POST /api/streams", answer("s3"))
        _ = try? await impatient.start(name: "L", opponent: "", team: "", matchId: nil)
        try await Task.sleep(for: .seconds(1))
        XCTAssertFalse(platform.lines().contains("DELETE /api/streams/s3"), "it may be tried again")
        impatient.giveUp()
        await eventually("stoppad") { self.platform.lines().contains("DELETE /api/streams/s3") }
    }

    /// Tried again, and the platform gave the same broadcast.
    func testTheBroadcastInUseIsNeverStopped() async throws {
        let (start, _) = live(patience: 0.5)
        platform.delay = 0.8
        platform.next("POST /api/streams", answer("s1"))
        _ = try? await start.start(name: "L", opponent: "", team: "", matchId: nil)
        platform.delay = 0
        platform.next("POST /api/streams", answer("s1"))
        let info = try await start.start(name: "L", opponent: "", team: "", matchId: nil)
        XCTAssertEqual(info.id, "s1")
        try await Task.sleep(for: .seconds(1))
        start.giveUp()
        try await Task.sleep(for: .seconds(0.3))
        XCTAssertEqual(platform.lines("DELETE"), [])
    }

    // MARK: - 7. Which match it was, said afterwards

    func testTheMatchIsToldWhileItIsWorkedOnAndWhenItIsDone() async throws {
        let id = try TestRecording.make(in: store, apiUrl: platform.url, mode: .local)
        let up = uploader()
        up.kick()
        await eventually("uppe") { self.store[id]?.status?.state == .processing }
        store.update(id) { $0.manifest.matchId = "m7" }
        up.uploadNow()
        await up.settle()
        XCTAssertEqual(platform.manifests[id]?.matchId, "m7")

        platform.setState("done", of: id)
        up.uploadNow()
        await up.settle()
        XCTAssertEqual(store[id]?.hasFiles, false)
        // The files are gone. The manifest still says which they were.
        store.update(id) { $0.manifest.events.append(.init(id: "r", type: .result, at: Date(), home: 3, away: 1)) }
        platform.forget()
        up.uploadNow()
        await up.settle()
        XCTAssertEqual(platform.manifests[id]?.events.last?.home, 3)
        XCTAssertEqual(platform.manifests[id]?.parts.first?.pieces.count, 6)
        XCTAssertEqual(platform.lines(), ["POST /api/recordings"])
        platform.forget()
        up.uploadNow()
        await up.settle()
        XCTAssertEqual(platform.lines(), [], "nothing more to say")
        XCTAssertNil(MatchQuestion.candidate(store.recordings, apiUrl: platform.url), "it has a match")
    }

    func testAMatchThatCannotBeSavedIsSaidAndNotTriedForEver() async throws {
        let id = try TestRecording.make(in: store, apiUrl: platform.url, mode: .local)
        let up = uploader()
        up.kick()
        await eventually("uppe") { self.store[id]?.status?.state == .processing }
        platform.setState("done", of: id)
        platform.removeMatch("m7")
        store.update(id) { $0.manifest.matchId = "m7" }
        up.uploadNow()
        await up.settle()
        XCTAssertEqual(platform.manifests[id]?.matchId, nil)
        XCTAssertEqual(store[id]?.hasNews, true, "not marked as sent")
        XCTAssertEqual(store[id]?.upload?.refusals, 1)
        // Not at once.
        platform.forget()
        for _ in 0..<3 { up.uploadNow(); await up.settle() }
        XCTAssertEqual(platform.lines("POST"), [])
        // Twice more, and then it is said.
        for _ in 0..<4 {
            store.update(id) { $0.note { if $0.announceAgainAt != nil { $0.announceAgainAt = Date() } } }
            up.uploadNow()
            await up.settle()
        }
        XCTAssertEqual(platform.lines("POST").count, 2)
        let words = RecordingWords.of(store[id]!, .init(apiUrl: platform.url))
        XCTAssertEqual(words.tone, .warning)
        XCTAssertTrue(words.text.contains("kunde inte spara matchen"), words.text)
        // Another match is another matter.
        store.update(id) { $0.manifest.matchId = "m8" }
        up.uploadNow()
        await up.settle()
        XCTAssertEqual(platform.manifests[id]?.matchId, "m8")
        XCTAssertEqual(RecordingWords.of(store[id]!, .init(apiUrl: platform.url)).tone, .good)
    }

    func testAPlatformThatDoesNotSayHasTakenIt() async throws {
        platform.saysAccepted = false
        let id = try TestRecording.make(in: store, apiUrl: platform.url)
        let up = uploader()
        up.kick()
        await eventually("uppe") { self.store[id]?.status?.state == .processing }
        XCTAssertNil(store[id]?.upload?.refusals)
        platform.forget()
        up.uploadNow()
        await up.settle()
        XCTAssertEqual(platform.lines("POST"), [])
    }

    /// The viewers were told that the rest comes. It does not if it is deleted.
    func testDeletingTheRestOfABroadcastTellsTheViewers() async throws {
        let id = try TestRecording.make(in: store, apiUrl: platform.url, streamIds: ["s1"])
        store.update(id) { $0.note { $0.promisedRest = true } }
        try await uploader().delete(id)
        XCTAssertEqual(platform.requests.first { $0.path == "/api/broadcast/recording-only" }?.json["on"] as? Bool, false)
    }

    // MARK: - 8. Giving up the broadcast

    func testNothingIsSaidAboutABroadcastThatWasGivenUp() async throws {
        // Takes the connection and never answers.
        let deaf = try DeafServer()
        defer { deaf.close() }
        for givesUp in [true, false] {
            let service = StreamService()
            Task { await service.start(rtmpUrl: "rtmp://127.0.0.1:\(deaf.port)/live/x", streamId: "x") }
            await eventually("ansluter") { deaf.connections > (givesUp ? 0 : 1) }
            if givesUp { await service.stop() } else { await service.pauseStream(type: .period) }
            XCTAssertNil(service.error)
            deaf.hangUp()
            for _ in 0..<15 {
                try await Task.sleep(for: .milliseconds(200))
                XCTAssertNil(service.error)
                XCTAssertFalse(service.isConnected)
            }
        }
    }

    func testAFailureIsSaidInSwedish() async throws {
        let service = StreamService()
        let seen = Box<[String]>([])
        let watch = service.$error.sink { text in if let text { seen.value.append(text) } }
        Task { await service.start(rtmpUrl: "rtmp://127.0.0.1:1/live/x", streamId: "x") }
        await eventually("sagt") { seen.value.contains("Når inte sändningen. Appen försöker igen.") }
        await service.stop()
        XCTAssertNil(service.error)
        watch.cancel()
    }

    // MARK: - 9. Storage takes it, the platform misses it

    func testAFileThatIsMissedForEverIsSentLessAndLessOften() async throws {
        let id = try TestRecording.make(in: store, apiUrl: platform.url)
        let up = uploader()
        platform.uploadsLeft = 0
        up.kick()
        await eventually("anmäld") { self.platform.manifests[id] != nil }
        platform.replaceManifest(id) { m in
            let p = m.parts[0].pieces[1]
            m.parts[0].pieces[1] = .init(n: p.n, start: p.start, duration: p.duration, bytes: p.bytes + 1)
        }
        platform.uploadsLeft = .max
        await eventually("uppe en gång") { self.platform.puts.contains("p1/00002.m4s") }
        try await Task.sleep(for: .seconds(4))
        // At once, after 0.4, 0.8, 1.6 and 3.2 s.
        let times = platform.puts.filter { $0 == "p1/00002.m4s" }.count
        XCTAssertLessThanOrEqual(times, 6)
        XCTAssertGreaterThanOrEqual(times, 3)
        XCTAssertNotNil(store[id]?.upload?.error)
        XCTAssertEqual(UploadPlan.waitBeforeResending(1, [5, 15, 60, 300]), 0)
        XCTAssertEqual(UploadPlan.waitBeforeResending(2, [5, 15, 60, 300]), 5)
        XCTAssertEqual(UploadPlan.waitBeforeResending(5, [5, 15, 60, 300]), 300)
        XCTAssertEqual(UploadPlan.waitBeforeResending(6, [5, 15, 60, 300]), 600)
        XCTAssertEqual(UploadPlan.waitBeforeResending(40, [5, 15, 60, 300]), 6 * 3600)
    }

    /// Asked while the last files are on their way, and answered when they have arrived.
    func testAnOldAnswerDoesNotSendTheFilesAgain() async throws {
        let id = try TestRecording.make(in: store, apiUrl: platform.url)
        (platform.storeDelay, platform.statusDelay) = (0.6, 2.5)
        let up = uploader()
        up.kick()
        await eventually("på väg") { self.platform.lines("upload-urls").count == 1 }
        try await Task.sleep(for: .seconds(0.3))
        up.uploadNow()
        await eventually("uppe") { self.store[id]?.status?.state == .processing }
        XCTAssertEqual(platform.puts.count, Set(platform.puts).count, "\(platform.puts)")
    }

    // MARK: - 12. The star

    func testTheStarWaitsFromThePress() async throws {
        let star = StarCooldown(seconds: 0.3)
        star.pressed()
        XCTAssertFalse(star.isReady)
        try await Task.sleep(for: .seconds(0.5))
        XCTAssertTrue(star.isReady, "whatever the network is doing")
        XCTAssertGreaterThanOrEqual(StarCooldown.seconds, 5, "the platform refuses one that comes sooner")
    }
}
