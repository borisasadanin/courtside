import XCTest
@testable import CourtsideCamera

@MainActor
final class RecordingScreensTests: XCTestCase {
    // MARK: - Space (#277)

    /// Filmed without a network after a fresh start, where the platform's version
    /// is not known: the result is asked for all the same (#262).
    func testTheResultIsAskedForWithoutANetwork() {
        let club = Club.shared
        let before = (club.platformVersion, club.platformFeatures)
        defer { (club.platformVersion, club.platformFeatures) = before }
        club.platformVersion = nil
        club.platformFeatures = []
        XCTAssertFalse(club.supportsMatchResult)
        club.platformFeatures = ["recordings"]
        XCTAssertTrue(club.supportsMatchResult)
    }

    /// Nothing reconnects in a pause, and the screen must not say that it does.
    func testAPauseTakesAwayTheReconnectingNote() async {
        let service = StreamService()
        service.error = "Återansluter om 8s..."
        await service.pauseStream(type: .period)
        XCTAssertNil(service.error)
        XCTAssertTrue(service.isPaused)
    }

    func testWhatIsSaidWhenItIsDone() throws {
        let store = RecordingStore(root: temporaryFolder())
        var recording = try XCTUnwrap(store[try TestRecording.make(in: store, apiUrl: "a")])
        recording.status = status(.done)
        let around = RecordingWords.Surroundings(apiUrl: "a")
        recording.manifest.mode = .live
        XCTAssertTrue(RecordingWords.of(recording, around).text.hasPrefix("Klar. Reprisen är bytt"))
        recording.manifest.mode = .local
        XCTAssertFalse(RecordingWords.of(recording, around).text.contains("Reprisen"))
        recording.status = status(.deleted)
        XCTAssertEqual(RecordingWords.of(recording, around).text, "Klubben har raderat matchen. Radera filen här också.")
    }

    /// A copy of a match the club has deleted is never offered, and of another
    /// club's only if that club allowed it when it was filmed (#283).
    func testWhoMaySaveACopy() throws {
        let store = RecordingStore(root: temporaryFolder())
        let id = try TestRecording.make(in: store, apiUrl: "https://klubben.example")
        var recording = try XCTUnwrap(store[id])
        func may(_ paired: String?, _ allows: Bool) -> Bool { recording.mayBeCopied(apiUrl: paired, clubAllows: allows) }
        XCTAssertTrue(may("https://klubben.example", true))
        XCTAssertFalse(may("https://klubben.example", false))
        XCTAssertFalse(may("https://annan.example", true), "not known what the club said")
        XCTAssertFalse(may(nil, true))
        recording.allowsCopies = false
        XCTAssertFalse(may("https://annan.example", true))
        recording.allowsCopies = true
        XCTAssertTrue(may("https://annan.example", false))
        XCTAssertTrue(may(nil, false))
        XCTAssertFalse(may("https://klubben.example", false), "the club has changed its mind")
        recording.status = status(.deleted)
        XCTAssertFalse(may("https://klubben.example", true))
        XCTAssertFalse(may("https://annan.example", true))
    }

    func testSpaceInWords() {
        XCTAssertEqual(RecordingSpace.describe(free: 12_400_000_000, .high), "Ledigt 12 GB – räcker till cirka 2 matcher i Hög")
        XCTAssertEqual(RecordingSpace.describe(free: 6_200_000_000, .high), "Ledigt 6,2 GB – räcker till cirka 1 match i Hög")
        XCTAssertEqual(RecordingSpace.describe(free: 4_000_000_000, .high), "Ledigt 4 GB – räcker inte till en hel match i Hög")
        XCTAssertEqual(RecordingSpace.describe(free: 200_000_000_000, .low), "Ledigt 200 GB – räcker till mer än 10 matcher i Låg")
        XCTAssertEqual(RecordingSpace.lowerThatFits(.high, free: 4_000_000_000), .medium)
        // What the recorder leaves alone is not counted on here either.
        XCTAssertEqual(RecordingSpace.reserve, PhoneWarnings.reservedBytes)
        XCTAssertEqual(RecordingSpace.matches(in: PhoneWarnings.reservedBytes + RecordingSpace.bytes(.low) - 1, .low), 0)
        let low = RecordingSpace.reserve + RecordingSpace.bytes(.low)
        XCTAssertEqual(RecordingSpace.lowerThatFits(.high, free: low), .low)
        XCTAssertNil(RecordingSpace.lowerThatFits(.high, free: low - 1))
        XCTAssertNil(RecordingSpace.lowerThatFits(.high, free: 900_000_000))
        XCTAssertNil(RecordingSpace.lowerThatFits(.low, free: 900_000_000))
    }

    func testWhatIsRecorded() {
        XCTAssertEqual(RecordingSettings.recordedQuality(choice: .sameAsLive, live: .medium), .medium)
        XCTAssertNil(RecordingSettings.recordedQuality(choice: .off, live: .medium))
        XCTAssertEqual(RecordingSettings.recordedQuality(choice: .better, live: .low, own: .medium), .medium)
        XCTAssertEqual(RecordingSettings.recordedQuality(choice: .better, live: .high, own: .low), .high, "never below the broadcast")
        XCTAssertEqual(RecordingSettings.recordedQuality(choice: .better, live: nil, own: .low), .low)
    }

    // MARK: - Deleting (#282)

    func testAssistiveTechnologyNeedsTwoPressesThreeSecondsApart() {
        var g = DeleteGuard()
        let t = Date()
        XCTAssertEqual(g.press(at: t), .armed)
        XCTAssertEqual(g.press(at: t + 1), .wait)
        XCTAssertEqual(g.press(at: t + 2.9), .wait)
        XCTAssertEqual(g.press(at: t + 3.1), .delete)
        XCTAssertEqual(g.press(at: t + 3.2), .armed, "one at a time")
        XCTAssertEqual(g.press(at: t + 60), .armed, "a press long ago does not count")
    }

    func testWhatIsSaidAboutARecording() throws {
        let store = RecordingStore(root: temporaryFolder())
        let id = try TestRecording.make(in: store, apiUrl: "https://klubben.example", mode: .local)
        var around = RecordingWords.Surroundings(apiUrl: "https://klubben.example")
        var recording = try XCTUnwrap(store[id])
        func words() -> RecordingWords { .of(recording, around) }

        XCTAssertEqual(words().text, "Inte uppladdad")
        XCTAssertEqual(RecordingWords.loss(recording), "Matchen finns bara på den här telefonen.")
        around.isWifi = false
        XCTAssertEqual(words().text, "Inte uppladdad. Väntar på wifi.")
        around.allowsCellular = true
        around.current = id
        around.sentBytes = Int64(Double(recording.manifest.totalBytes) * 0.495)
        XCTAssertEqual(words().text, "Laddar upp, 49 %")
        around.supportsRecordings = false
        XCTAssertFalse(words().canUpload)
        around.supportsRecordings = true
        around.apiUrl = "https://annan.example"
        XCTAssertTrue(words().text.contains("klubben.example"))
        around.apiUrl = "https://klubben.example"

        recording.manifest.mode = .live
        XCTAssertTrue(RecordingWords.loss(recording).contains("sämre kvalitet"))
        recording.note { $0.completed = true }
        XCTAssertEqual(words().text, "Uppladdad. Klubben gör i ordning reprisen.")
        recording.status = status(.failed, error: "Ljudet saknas.")
        XCTAssertTrue(RecordingWords.loss(recording).contains("sämre kvalitet"), "it is not on its way any more")
        XCTAssertEqual(words().text, "Reprisen kunde inte göras. Ljudet saknas.")
        XCTAssertTrue(words().canUpload)
        recording.status = status(.deleted)
        XCTAssertFalse(words().canUpload)
        recording.status = status(.done)
        XCTAssertEqual(words().tone, .good)
    }

    private func status(_ state: RecordingStatus.State, error: String? = nil) -> RecordingStatus {
        .init(recordingId: "x", state: state, need: "all", missing: [], streamId: nil, receivedBytes: 0, totalBytes: 0, error: error)
    }

    // MARK: - Without a network (#297, #299)

    private func match(_ own: String, _ opponent: String, date: String = "2026-12-14") -> ScheduledMatch {
        ScheduledMatch(
            id: own + opponent, date: date, time: "14:00", venue: nil, ownTeam: .init(name: own, shortName: nil),
            opponent: .init(name: opponent, shortName: nil), status: nil
        )
    }

    func testTheScheduleIsKeptForTheClubItBelongsTo() {
        let defaults = temporaryDefaults()
        ScheduleCache.save([match("A", "B"), match("A", "C", date: "2026-12-20")], apiUrl: "x", defaults: defaults)
        XCTAssertEqual(ScheduleCache.matches(on: "2026-12-20", apiUrl: "x", defaults: defaults).map(\.opponent.name), ["C"])
        XCTAssertEqual(ScheduleCache.matches(on: "2026-12-20", apiUrl: "y", defaults: defaults), [])
    }

    func testAsksOnlyWhenTheDayHasOtherMatches() {
        let day = [match("Hemmalaget", "Gästerna")]
        XCTAssertFalse(MatchQuestion.isOpen(team: "hemmalaget ", opponent: "GÄSTERNA", matches: day))
        XCTAssertTrue(MatchQuestion.isOpen(team: "Hemmalaget", opponent: "Gästrna", matches: day))
        XCTAssertFalse(MatchQuestion.isOpen(team: "Hemmalaget", opponent: "Gästrna", matches: []))
    }

    func testBackgroundUploadDoesNotConfirmAMisspelling() throws {
        let made = try JSONDecoder().decode(ScheduledMatch.self, from: Data("""
        {"id":"m","date":"2026-12-14","ownTeam":{"name":"A"},"opponent":{"name":"Naka"},"source":"camera","status":"ended"}
        """.utf8))
        let day = [made, match("A", "Nacka")]
        XCTAssertTrue(MatchQuestion.isOpen(team: "A", opponent: "Naka", matches: day))
        XCTAssertFalse(MatchQuestion.isOpen(team: "A", opponent: "Nacka", matches: day))
        XCTAssertFalse(MatchQuestion.isOpen(team: "A", opponent: "Naka", matches: [made]))
    }

    func testAsksOnceAndOnlyAboutATypedMatch() throws {
        let store = RecordingStore(root: temporaryFolder())
        _ = try TestRecording.make(in: store, apiUrl: "x")
        _ = try TestRecording.make(in: store, apiUrl: "x", mode: .local, matchId: "m")
        XCTAssertNil(MatchQuestion.candidate(store.recordings, apiUrl: "x"))
        let id = try TestRecording.make(in: store, apiUrl: "x", mode: .local)
        XCTAssertEqual(MatchQuestion.candidate(store.recordings, apiUrl: "x")?.id, id)
        XCTAssertNil(MatchQuestion.candidate(store.recordings, apiUrl: "y"))
        store.update(id) { $0.note { $0.askedForMatch = true } }
        XCTAssertNil(MatchQuestion.candidate(store.recordings, apiUrl: "x"))
    }

    func testTellsTheViewersWhenThereIsANetwork() async throws {
        let platform = try FakePlatform()
        defer { platform.close() }
        let api = APIService(credentials: { [url = platform.url] in PairingCredentials(apiUrl: url, token: "token", clubName: "K") })
        let notice = RecordingOnlyNotice(api: api, pause: .milliseconds(30))
        platform.isDown = true
        notice.begin(MatchSession(stream: nil, matchId: "m1", cameraName: "L", team: "Hemmalaget", opponent: "Gästerna"))
        try await Task.sleep(for: .milliseconds(150))
        platform.forget()
        platform.isDown = false
        await eventually("meddelat") { !platform.lines("recording-only").isEmpty }
        try await Task.sleep(for: .milliseconds(150))
        XCTAssertEqual(platform.lines("recording-only").count, 1)
        XCTAssertEqual(platform.requests.last?.json["matchId"] as? String, "m1")
        XCTAssertEqual(platform.requests.last?.json["on"] as? Bool, true)
    }

    func testATypedMatchThatMayBeAnotherIsNotToldAbout() async throws {
        let platform = try FakePlatform()
        defer { platform.close() }
        platform.matches = [[
            "id": "m1", "date": "2026-12-14", "ownTeam": ["name": "Hemmalaget"], "opponent": ["name": "Gästerna"],
        ]]
        let api = APIService(credentials: { [url = platform.url] in PairingCredentials(apiUrl: url, token: "token", clubName: "K") })
        var session = MatchSession(stream: nil, cameraName: "L", team: "Hemmalaget", opponent: "Gästrna")
        let settled = await RecordingOnlyNotice.tell(session, api: api, apiUrl: platform.url)
        XCTAssertTrue(settled)
        XCTAssertEqual(platform.lines("recording-only"), [])
        session.opponent = "Gästerna"
        _ = await RecordingOnlyNotice.tell(session, api: api, apiUrl: platform.url)
        XCTAssertEqual(platform.lines("recording-only").count, 1)
    }

    func testComingBackAsksForTheSameStream() async throws {
        let platform = try FakePlatform()
        defer { platform.close() }
        let api = APIService(credentials: { [url = platform.url] in PairingCredentials(apiUrl: url, token: "token", clubName: "K") })
        platform.next("/api/streams", .init(json: [
            "id": "s1", "name": "L", "rtmpUrl": "r", "hlsUrl": "h", "createdAt": "", "resumed": true, "partNumber": 2,
        ]))
        let info = try await api.createStream(name: "L", matchId: "m1", resumeStreamId: "s1")
        XCTAssertEqual(info.resumed, true)
        XCTAssertEqual(platform.requests.last?.json["resumeStreamId"] as? String, "s1")
        XCTAssertEqual(platform.requests.last?.json["matchId"] as? String, "m1")
    }
}
