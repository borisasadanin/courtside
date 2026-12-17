import UserNotifications
import XCTest
@testable import CourtsideCamera

/// Recordings on disk with small files that hold nothing but numbers.
enum TestRecording {
    @MainActor
    static func make(
        in store: RecordingStore, apiUrl: String, mode: RecordingManifest.Mode = .live, streamIds: [String] = [],
        matchId: String? = nil, parts: Int = 1, pieces: Int = 6, clips: [(part: Int, offset: Double)] = [],
        isFinished: Bool = true, startedAt: Date = Date().addingTimeInterval(-7200)
    ) throws -> String {
        let id = UUID().uuidString.lowercased()
        let built = (1...parts).map { n in
            RecordingManifest.Part(
                n: n, startedAt: startedAt.addingTimeInterval(Double(n) * 1000), quality: "high", bitrate: 5_000_000, initBytes: 40 + n,
                pieces: (1...pieces).map { .init(n: $0, start: Double($0 - 1) * 10, duration: 10, bytes: 1000 + n * 100 + $0) },
                ended: isFinished ? .stop : nil
            )
        }
        let manifest = RecordingManifest(
            recordingId: id, final: isFinished, mode: mode, streamIds: streamIds, matchId: matchId, cameraName: "Läktaren",
            team: "Hemmalaget", opponent: "Gästerna", matchDate: "2026-12-14", startedAt: startedAt,
            endedAt: isFinished ? Date() : nil, parts: built,
            events: clips.enumerated().map { i, clip in
                .init(id: "clip\(i)", type: .clip, at: startedAt, part: clip.part, offset: clip.offset, team: "own")
            },
            liveQuality: mode == .live ? "low" : nil
        )
        for (name, bytes) in manifest.files {
            let url = RecordingStore.folder(id, in: store.root).appendingPathComponent(name)
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try Data(repeating: 7, count: bytes).write(to: url)
        }
        try store.add(StoredRecording(manifest: manifest, apiUrl: apiUrl, isFinished: isFinished))
        return id
    }
}

final class FakeReminderCenter: ReminderCenter, @unchecked Sendable {
    private let lock = NSLock()
    private var _requests: [UNNotificationRequest] = []
    var requests: [UNNotificationRequest] { lock.withLock { _requests } }
    func add(_ request: UNNotificationRequest) async throws { lock.withLock {
            // As iOS: one with the same name takes the place of the one before.
            _requests.removeAll { $0.identifier == request.identifier }
            _requests.append(request)
        }
    }
    func pendingIds() async -> [String] { requests.map(\.identifier) }
    func remove(_ ids: [String]) { lock.withLock { _requests.removeAll { ids.contains($0.identifier) } } }
}

@MainActor
final class RecordingUploaderTests: XCTestCase {
    private var platform: FakePlatform!
    private var root: URL!
    private var store: RecordingStore!
    private var reminders: FakeReminderCenter!
    /// The club the camera is paired with.
    private let paired = Box("")
    private var club: String {
        get { paired.value }
        set { paired.value = newValue }
    }
    private var isSupported = true
    private let cellular = Box(false)

    override func setUp() async throws {
        platform = try FakePlatform()
        root = temporaryFolder()
        store = RecordingStore(root: root)
        reminders = FakeReminderCenter()
        club = platform.url
        isSupported = true
        cellular.value = false
    }

    override func tearDown() async throws { platform.close() }

    private func uploader(configuration: URLSessionConfiguration = .ephemeral, maxQueued: Int = 800) -> RecordingUploader {
        let api = APIService(credentials: { [paired] in
            PairingCredentials(apiUrl: paired.value, token: "token", clubName: "Klubben")
        })
        configuration.httpMaximumConnectionsPerHost = 1
        return RecordingUploader(
            store: store, api: api, reminders: UploadReminders(center: reminders),
            isSupported: { [unowned self] in isSupported }, allowsCellular: { [cellular] in cellular.value },
            configuration: configuration, maxQueued: maxQueued, backoff: [0.05, 0.1]
        )
    }

    private func files(_ id: String) -> [String] { store[id]!.manifest.files.map(\.name) }
    private func media(_ id: String) -> Int {
        (FileManager.default.enumerator(atPath: store.folder(id).path)?.allObjects as? [String] ?? [])
            .filter { $0.hasSuffix(".m4s") || $0.hasSuffix(".mp4") }.count
    }

    // MARK: - The whole way

    func testHighlightsGoFirstAndTheFilesAreDeletedWhenThePlatformIsDone() async throws {
        let id = try TestRecording.make(in: store, apiUrl: club, parts: 2, pieces: 8, clips: [(2, 45)])
        let all = files(id)
        let up = uploader()
        up.kick()
        await eventually("allt uppe") { self.store[id]?.status?.state == .processing }

        // 45 s into part 2, from 12 s before to 6 s after: pieces 4, 5 and 6.
        let clips: Set<String> = ["p2/init.mp4", "p2/00004.m4s", "p2/00005.m4s", "p2/00006.m4s"]
        XCTAssertEqual(Set(platform.puts.prefix(4)), clips)
        XCTAssertEqual(Set(platform.puts), Set(all))
        XCTAssertEqual(platform.puts.count, all.count, "nothing is sent twice")
        let scopes = platform.requests.filter { $0.path.hasSuffix("/complete") }.map { $0.json["scope"] as? String }
        XCTAssertEqual(scopes, ["clips", "all"])
        let clipsAt = try XCTUnwrap(platform.lines().firstIndex { $0.hasSuffix("/complete") })
        XCTAssertEqual(platform.lines().prefix(clipsAt).filter { $0.hasPrefix("PUT /storage") }.count, 4)
        XCTAssertEqual(platform.manifests[id]?.final, true)
        XCTAssertNotNil(platform.manifests[id]?.sentAt)
        XCTAssertEqual(store[id]?.uploadedBytes, store[id]?.manifest.totalBytes)

        XCTAssertEqual(media(id), all.count, "processing is not a receipt")
        platform.setState("done", of: id)
        up.uploadNow()
        await up.settle()
        XCTAssertEqual(media(id), 0)
        XCTAssertEqual(store[id]?.status?.state, .done)
        XCTAssertEqual(store.totalBytes, 0)
        XCTAssertNotNil(RecordingStore(root: root)[id]?.upload?.filesDeletedAt)
    }

    func testAWholeBroadcastIsNotUploaded() async throws {
        platform.need = "none"
        let id = try TestRecording.make(in: store, apiUrl: club, streamIds: ["s1"])
        let up = uploader()
        up.kick()
        await up.settle()
        XCTAssertEqual(platform.puts, [])
        XCTAssertEqual(media(id), 0)
    }

    func testMoreThanOneBatchOfAddresses() async throws {
        let id = try TestRecording.make(in: store, apiUrl: club, pieces: 450)
        let up = uploader(maxQueued: 300)
        up.kick()
        await eventually("allt uppe", within: 60) { self.store[id]?.status?.state == .processing }
        let sizes = platform.requests.filter { $0.path.hasSuffix("/upload-urls") }.map { ($0.json["files"] as! [String]).count }
        // A dropped connection may add a small batch at the end.
        XCTAssertEqual(Array(sizes.prefix(2)), [200, 100])
        XCTAssertGreaterThanOrEqual(sizes.reduce(0, +), 451)
        XCTAssertEqual(Set(platform.puts).count, 451)
    }

    // MARK: - When it goes wrong

    func testGoesOnFromWhatIsMissingAfterACrash() async throws {
        let id = try TestRecording.make(in: store, apiUrl: club, pieces: 10)
        platform.uploadsLeft = 5
        var up: RecordingUploader? = uploader()
        up!.kick()
        await eventually("fem filer uppe") { self.platform.puts.count == 5 }
        platform.isDown = true
        // Gone in the middle: a new store and a new uploader on the same folder.
        up!.isFilming = true
        up = nil
        store = RecordingStore(root: root)
        platform.isDown = false
        platform.uploadsLeft = .max
        let again = uploader()
        again.kick()
        await eventually("allt uppe") { self.store[id]?.status?.state == .processing }
        XCTAssertEqual(platform.puts.count, 11, "what had arrived is not sent again")
        XCTAssertEqual(Set(platform.puts).count, 11)
    }

    func testALostNetworkIsTriedAgainByItself() async throws {
        let id = try TestRecording.make(in: store, apiUrl: club)
        platform.isDown = true
        let up = uploader()
        up.kick()
        await up.settle()
        XCTAssertNil(store[id]?.status)
        XCTAssertNil(store[id]?.upload?.error, "no network is nothing to report")
        platform.isDown = false
        await eventually("allt uppe") { self.store[id]?.status?.state == .processing }
    }

    func testExpiredAddressesAreFetchedAgain() async throws {
        let id = try TestRecording.make(in: store, apiUrl: club)
        platform.expireAddresses()
        let up = uploader()
        // The first series is refused by storage, the second is not.
        up.kick()
        await eventually("allt uppe") { self.store[id]?.status?.state == .processing }
        XCTAssertEqual(platform.lines("upload-urls").count, 1)

        let second = try TestRecording.make(in: store, apiUrl: club)
        platform.forget()
        platform.expireAddresses()
        platform.expireAddresses()
        platform.next("upload-urls", .init(json: [
            "contentType": "video/mp4", "expiresAt": "",
            "urls": Dictionary(uniqueKeysWithValues: files(second).map { ($0, "\(club)/storage/\(second)/\($0)?series=0") }),
        ]))
        up.kick()
        await eventually("allt uppe igen") { self.store[second]?.status?.state == .processing }
        XCTAssertEqual(platform.lines("upload-urls").count, 2)
        XCTAssertEqual(platform.puts.count, 7)
    }

    func testA409SaysWhatToSendAgain() async throws {
        let id = try TestRecording.make(in: store, apiUrl: club)
        let lost = "\(id)/p1/00003.m4s"
        platform.next("/complete", .init(status: 409, json: [
            "recordingId": id, "state": "waiting", "need": "all", "missing": ["p1/00003.m4s"],
            "streamId": NSNull(), "receivedBytes": 0, "totalBytes": 0, "error": NSNull(),
        ]))
        let up = uploader()
        up.kick()
        await eventually("allt uppe") { self.store[id]?.status?.state == .processing }
        XCTAssertEqual(platform.puts.filter { $0 == "p1/00003.m4s" }.count, 2)
        XCTAssertEqual(platform.puts.count, 8)
        XCTAssertNotNil(platform.stored[lost])
    }

    func testAMatchTheAdminDeletedKeepsItsFilesAndIsLeftAlone() async throws {
        let id = try TestRecording.make(in: store, apiUrl: club)
        platform.setState("deleted", of: id)
        let up = uploader()
        up.kick()
        await up.settle()
        XCTAssertEqual(store[id]?.status?.state, .deleted)
        XCTAssertEqual(media(id), 7)
        platform.forget()
        up.kick()
        await up.settle()
        XCTAssertEqual(platform.lines(), [])
    }

    func testAFailureKeepsTheFilesAndCanBeTriedAgain() async throws {
        let id = try TestRecording.make(in: store, apiUrl: club)
        platform.afterAll = "failed"
        let up = uploader()
        up.kick()
        await eventually("misslyckad") { self.store[id]?.status?.state == .failed }
        await up.settle()
        XCTAssertEqual(media(id), 7)
        XCTAssertEqual(store[id]?.status?.error, "Ljudet saknas")
        platform.afterAll = "processing"
        platform.forget()
        up.uploadNow(id)
        await eventually("i arbete") { self.store[id]?.status?.state == .processing }
        XCTAssertEqual(platform.puts, [])
    }

    func testARefusedManifestIsToldInWords() async throws {
        let id = try TestRecording.make(in: store, apiUrl: club)
        platform.next("POST /api/recordings", .refusal(400, "invalid_manifest"))
        let up = uploader()
        up.kick()
        await up.settle()
        XCTAssertEqual(store[id]?.upload?.error, "Nej: invalid_manifest")
        XCTAssertEqual(media(id), 7)
    }

    func testAFailedRecordingSendsWhatThePlatformHasCleanedAway() async throws {
        let id = try TestRecording.make(in: store, apiUrl: club)
        platform.afterAll = "failed"
        let up = uploader()
        up.kick()
        await eventually("misslyckad") { self.store[id]?.status?.state == .failed }
        await up.settle()
        platform.afterAll = "processing"
        platform.lose("\(id)/p1/00002.m4s")
        platform.forget()
        up.uploadNow(id)
        await eventually("i arbete") { self.store[id]?.status?.state == .processing }
        XCTAssertEqual(platform.puts, ["p1/00002.m4s"])
    }

    // MARK: - What the platform refuses

    func testAnotherCamerasRecordingIsKeptAndLeftAlone() async throws {
        let foreign = try TestRecording.make(in: store, apiUrl: club)
        let own = try TestRecording.make(in: store, apiUrl: club)
        platform.giveAway(foreign)
        let up = uploader()
        up.kick()
        await eventually("den egna uppe") { self.store[own]?.status?.state == .processing }
        XCTAssertEqual(media(foreign), 7)
        XCTAssertEqual(store[foreign]?.upload?.isSomebodyElses, true)
        XCTAssertEqual(store[foreign]?.isSafeToDelete, false)
        platform.forget()
        for _ in 0..<3 {
            up.kick()
            await up.settle()
        }
        XCTAssertEqual(platform.lines("POST"), [], "no loop")
        // Only when the photographer asks.
        up.uploadNow(foreign)
        await up.settle()
        XCTAssertEqual(platform.lines("POST"), ["POST /api/recordings"])
        XCTAssertEqual(media(foreign), 7)
    }

    func testSendsTheManifestAgainWhenThePlatformHasNoFinalOne() async throws {
        let id = try TestRecording.make(in: store, apiUrl: club)
        platform.uploadsLeft = 3
        let up = uploader()
        up.kick()
        await eventually("tre uppe") { self.platform.puts.count == 3 }
        platform.replaceManifest(id) { $0.final = false }
        platform.forget()
        platform.uploadsLeft = .max
        await eventually("allt uppe") { self.store[id]?.status?.state == .processing }
        XCTAssertEqual(platform.lines("POST /api/recordings").filter { $0.hasSuffix("recordings") }.count, 1)
        XCTAssertEqual(platform.manifests[id]?.final, true)
    }

    func testReadsTheStatusAgainWhenNothingIsWanted() async throws {
        let id = try TestRecording.make(in: store, apiUrl: club)
        platform.next("upload-urls", .refusal(409, "not_waiting"))
        let up = uploader()
        up.kick()
        await eventually("allt uppe") { self.store[id]?.status?.state == .processing }
        XCTAssertEqual(platform.lines().prefix(3), [
            "POST /api/recordings", "POST /api/recordings/\(id)/upload-urls", "GET /api/recordings/\(id)",
        ])
        XCTAssertEqual(platform.puts.count, 7)
    }

    func testTooManyIsSaidAndTriedLater() async throws {
        let id = try TestRecording.make(in: store, apiUrl: club)
        platform.next("POST /api/recordings", .refusal(429, "too_many"))
        let up = uploader()
        up.kick()
        await up.settle()
        XCTAssertEqual(store[id]?.upload?.error, "Nej: too_many")
        await eventually("allt uppe") { self.store[id]?.status?.state == .processing }
        XCTAssertNil(store[id]?.upload?.error)
    }

    func testTheLimitOnRequestsIsNothingToReport() async throws {
        let id = try TestRecording.make(in: store, apiUrl: club)
        platform.next("POST /api/recordings", .refusal(429, "Too Many Requests"))
        let up = uploader()
        up.kick()
        await up.settle()
        XCTAssertNil(store[id]?.upload?.error)
        await eventually("allt uppe") { self.store[id]?.status?.state == .processing }
    }

    func testAFileThatIsGoneDoesNotHoldUpTheRest() async throws {
        let id = try TestRecording.make(in: store, apiUrl: club, isFinished: true)
        try FileManager.default.removeItem(at: store.url("p1/00002.m4s", of: id))
        let up = uploader()
        up.kick()
        await eventually("allt uppe") { self.store[id]?.status?.state == .processing }
        XCTAssertEqual(platform.manifests[id]?.parts[0].pieces.map(\.n), [1, 3, 4, 5, 6])
        XCTAssertEqual(platform.puts.count, 6)
    }

    // MARK: - When it has to wait

    func testWaitsWhileAMatchIsFilmed() async throws {
        let id = try TestRecording.make(in: store, apiUrl: club, pieces: 40)
        platform.uploadsLeft = 3
        let up = uploader()
        up.kick()
        await eventually("börjat") { self.platform.puts.count == 3 }
        up.isFilming = true
        await up.settle()
        try await Task.sleep(for: .milliseconds(200))
        platform.uploadsLeft = .max
        try await Task.sleep(for: .milliseconds(400))
        XCTAssertEqual(platform.puts.count, 3)
        up.isFilming = false
        await eventually("allt uppe") { self.store[id]?.status?.state == .processing }
        XCTAssertEqual(platform.puts.count, 41)
    }

    func testTheCellularSettingAlsoDecidesForWhatIsQueued() async throws {
        _ = try TestRecording.make(in: store, apiUrl: club, pieces: 30)
        platform.uploadsLeft = 0
        // Holds the first file, so that the rest stays in the queue.
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [StuckStorage.self]
        StuckStorage.reset()
        let up = uploader(configuration: configuration)
        up.kick()
        await eventually("köat") { StuckStorage.started.count >= 1 }
        XCTAssertTrue(StuckStorage.started.allSatisfy { !$0.allowsCellularAccess })
        let before = StuckStorage.started.count
        cellular.value = true
        up.cellularSettingChanged()
        await eventually("köat igen") { StuckStorage.started.count > before }
        await up.settle()
        XCTAssertTrue(StuckStorage.started.last!.allowsCellularAccess)
        XCTAssertGreaterThanOrEqual(StuckStorage.stopped, before)
    }

    func testNothingIsSentWithoutTheFeatureOrToAnotherClub() async throws {
        _ = try TestRecording.make(in: store, apiUrl: "https://annan.example")
        _ = try TestRecording.make(in: store, apiUrl: club, isFinished: false)
        let up = uploader()
        up.kick()
        await up.settle()
        _ = try TestRecording.make(in: store, apiUrl: club)
        isSupported = false
        up.kick()
        await up.settle()
        XCTAssertEqual(platform.lines(), [])
    }

    // MARK: - Around it

    func testAResultSetAfterwardsIsSentIn() async throws {
        let id = try TestRecording.make(in: store, apiUrl: club, mode: .local)
        let up = uploader()
        up.kick()
        await eventually("allt uppe") { self.store[id]?.status?.state == .processing }
        platform.forget()
        store.update(id) { $0.manifest.events.append(.init(id: "r", type: .result, at: Date(), home: 3, away: 1)) }
        up.uploadNow()
        await up.settle()
        XCTAssertEqual(platform.manifests[id]?.events.last?.home, 3)
        XCTAssertEqual(platform.puts, [])
        platform.forget()
        up.uploadNow()
        await up.settle()
        XCTAssertEqual(platform.lines(), ["GET /api/recordings/\(id)"], "the same manifest is sent once")
    }

    func testARestartDoesNotSendTheSameManifestAgain() async throws {
        let id = try TestRecording.make(in: store, apiUrl: club, startedAt: Date(timeIntervalSince1970: 1_797_000_000.1239))
        let up = uploader()
        up.kick()
        await eventually("allt uppe") { self.store[id]?.status?.state == .processing }
        for _ in 0..<3 {
            platform.forget()
            store = RecordingStore(root: root)
            let again = uploader()
            again.kick()
            await again.settle()
            XCTAssertEqual(platform.lines(), ["GET /api/recordings/\(id)"])
        }
    }

    func testAMatchLeftOpenByACrashIsEndedUnlessItGoesOn() async throws {
        let left = try TestRecording.make(in: store, apiUrl: club, isFinished: false)
        let goesOn = try TestRecording.make(in: store, apiUrl: club, isFinished: false)
        let up = uploader()
        let filmedNow = try TestRecording.make(in: store, apiUrl: club, isFinished: false)
        up.finishLeftOver(except: goesOn)
        XCTAssertEqual(store[left]?.isFinished, true)
        XCTAssertEqual(store[left]?.manifest.final, true)
        XCTAssertEqual(store[left]?.manifest.parts[0].ended, .crash)
        XCTAssertEqual(store[goesOn]?.isFinished, false)
        up.finishLeftOver(except: nil)
        XCTAssertEqual(store[goesOn]?.isFinished, true)
        XCTAssertEqual(store[filmedNow]?.isFinished, false, "the recorder's own is never touched")
    }

    func testDeletingFreesTheSpaceAndTellsTheViewers() async throws {
        let id = try TestRecording.make(in: store, apiUrl: club, mode: .local)
        let up = uploader()
        try await up.delete(id)
        XCTAssertNil(store[id])
        XCTAssertFalse(FileManager.default.fileExists(atPath: store.folder(id).path))
        let told = platform.requests.first { $0.path == "/api/broadcast/recording-only" }
        XCTAssertEqual(told?.json["on"] as? Bool, false)
        XCTAssertEqual(told?.json["team"] as? String, "Hemmalaget")
    }

    func testWithdrawalSurvivesOfflineDeletionRestartAndAnotherClub() async throws {
        let original = club
        let id = try TestRecording.make(in: store, apiUrl: club, mode: .local)
        let api = APIService(credentials: { PairingCredentials(apiUrl: original, token: "token", clubName: "K") })
        let session = MatchSession(stream: nil, cameraName: "L", team: "A", opponent: "B", matchDate: "2026-12-14")
        _ = await RecordingOnlyNotice.tell(session, api: api, apiUrl: club, recordingId: id, store: store)
        XCTAssertEqual(platform.requests.last?.json["recordingId"] as? String, id)
        XCTAssertEqual(platform.requests.last?.json["matchDate"] as? String, session.matchDate)
        store = RecordingStore(root: root)
        XCTAssertEqual(store[id]?.upload?.noticeMatchId, "m1")
        platform.isDown = true
        let first = uploader()
        try await first.delete(id)
        await first.settle()
        first.isFilming = true
        XCTAssertNil(store[id])
        platform.forget()
        platform.isDown = false
        store = RecordingStore(root: root)
        club = "https://annan.example"
        let next = uploader()
        next.kick()
        await next.settle()
        XCTAssertTrue(platform.requests.isEmpty)
        club = original
        next.uploadNow()
        await next.settle()
        next.kick()
        await next.settle()
        XCTAssertEqual(platform.lines("recording-only").count, 1)
        let body = platform.requests.last?.json
        XCTAssertEqual(body?["on"] as? Bool, false)
        XCTAssertEqual(body?["matchId"] as? String, "m1")
        XCTAssertEqual(body?["recordingId"] as? String, id)
        XCTAssertEqual(body?["matchDate"] as? String, "2026-12-14")
    }

    func testUnpairingCountsWhatIsNotUploaded() async throws {
        let id = try TestRecording.make(in: store, apiUrl: club)
        _ = try TestRecording.make(in: store, apiUrl: "https://annan.example")
        let up = uploader()
        XCTAssertEqual(up.notUploaded(for: club).map(\.id), [id])
        up.kick()
        await eventually("allt uppe") { self.store[id]?.status?.state == .processing }
        XCTAssertEqual(up.notUploaded(for: club).map(\.id), [])
        // Uploaded, but the club failed with it: it has to be sent again.
        platform.setState("failed", of: id)
        up.kick()
        await up.settle()
        XCTAssertEqual(up.notUploaded(for: club).map(\.id), [id])
        XCTAssertTrue(UploadReminders.needsReminder(store[id]!))
        platform.setState("deleted", of: id)
        up.uploadNow(id)
        await up.settle()
        XCTAssertEqual(up.notUploaded(for: club).map(\.id), [])
        XCTAssertFalse(UploadReminders.needsReminder(store[id]!))
    }

    // MARK: - Reminders

    func testRemindersFollowTheRecording() async throws {
        let id = try TestRecording.make(in: store, apiUrl: club, mode: .local)
        let reminders = UploadReminders(center: reminders)
        let ended = try XCTUnwrap(store[id]?.manifest.endedAt)
        reminders.sync(store.recordings, now: ended)
        await reminders.settle()
        let made = self.reminders.requests
        XCTAssertEqual(Set(made.map(\.identifier)), ["recording-\(id)-6h", "recording-\(id)-daily"])
        let first = made.first { $0.identifier.hasSuffix("6h") }?.trigger as? UNTimeIntervalNotificationTrigger
        XCTAssertEqual(try XCTUnwrap(first).timeInterval, 6 * 3600, accuracy: 1)
        let daily = try XCTUnwrap(made.first { $0.identifier.hasSuffix("daily") }?.trigger as? UNCalendarNotificationTrigger)
        XCTAssertTrue(daily.repeats)
        XCTAssertEqual(try XCTUnwrap(daily.nextTriggerDate()).timeIntervalSince(ended), 24 * 3600, accuracy: 3700)
        XCTAssertTrue(made[0].content.body.hasPrefix("Matchen Hemmalaget – Gästerna finns bara på den här telefonen."))

        reminders.sync(store.recordings, again: true)
        await reminders.settle()
        XCTAssertEqual(self.reminders.requests.count, 2, "not twice")

        store.update(id) { $0.note { $0.completed = true } }
        reminders.sync(store.recordings)
        await reminders.settle()
        XCTAssertEqual(self.reminders.requests.count, 0)
    }

    // MARK: - With iOS's own background uploads

    /// iOS takes no uploads from an app without a signature. Build with
    /// `CODE_SIGN_IDENTITY=-` rather than `CODE_SIGNING_ALLOWED=NO` to run this.
    func testTheBackgroundSession() async throws {
        let signature = Bundle.main.bundleURL.appendingPathComponent("_CodeSignature")
        try XCTSkipUnless(FileManager.default.fileExists(atPath: signature.path), "The app is not signed")
        let id = try TestRecording.make(in: store, apiUrl: club, pieces: 20, clips: [(1, 100)])
        let configuration = URLSessionConfiguration.background(withIdentifier: "test-\(UUID().uuidString)")
        let up = uploader(configuration: configuration)
        up.kick()
        await eventually("allt uppe", within: 60) { self.store[id]?.status?.state == .processing }
        XCTAssertEqual(Set(platform.puts).count, 21)
    }
}

/// Storage that takes an upload and never answers.
final class StuckStorage: URLProtocol {
    private static let lock = NSLock()
    private static var _started: [URLRequest] = []
    private static var _stopped = 0
    static var started: [URLRequest] { lock.withLock { _started } }
    static var stopped: Int { lock.withLock { _stopped } }
    static func reset() { lock.withLock { _started = []; _stopped = 0 } }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() { Self.lock.withLock { Self._started.append(request) } }
    override func stopLoading() { Self.lock.withLock { Self._stopped += 1 } }
}
