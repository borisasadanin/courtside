import HaishinKit
import UserNotifications
import XCTest
@testable import CourtsideCamera

/// A match that was filmed is never lost: not to a damaged file, a full phone, a
/// phone that is locked, or an app that nobody opens.
@MainActor
final class KeepingTests: XCTestCase {
    private var platform: FakePlatform!
    private var root: URL!
    private var store: RecordingStore!
    private var mixer: MediaMixer!
    private var camera: SyntheticCamera!
    private var defaults: UserDefaults!
    private var match: MatchInProgress!
    private var center: FakeReminderCenter!

    override func setUp() async throws {
        platform = try FakePlatform()
        root = temporaryFolder()
        defaults = temporaryDefaults()
        match = MatchInProgress(defaults: defaults)
        center = FakeReminderCenter()
        restart()
    }

    override func tearDown() async throws {
        await camera?.stop()
        await mixer?.stopRunning()
        platform.close()
        try? FileManager.default.removeItem(at: root)
    }

    /// What another start of the app would see.
    private func restart() {
        match = MatchInProgress(defaults: defaults)
        store = RecordingStore(root: root) { [match, url = platform.url] id in
            (url, match!.match.flatMap { $0.recordingId == id ? $0 : nil })
        }
    }

    private func uploader() -> RecordingUploader {
        let url = platform.url
        return RecordingUploader(
            store: store, api: APIService(credentials: { PairingCredentials(apiUrl: url, token: "token", clubName: "K") }),
            reminders: UploadReminders(center: center), isSupported: { true }, allowsCellular: { true },
            configuration: .ephemeral, backoff: [0.05, 0.1], inProgress: match
        )
    }

    private func film(
        _ session: MatchSession, quality: StreamQuality = .high, live: StreamQuality = .low,
        retryWhenFull: Duration = .seconds(1), freeSpace: @escaping () -> Int64? = { nil }
    ) async -> MatchRecording {
        if mixer == nil {
            mixer = MediaMixer(captureSessionMode: .manual)
            await mixer.startRunning()
            camera = SyntheticCamera(mixer: mixer, videoDelay: 0.1, width: 1280, height: 720)
            await camera.run()
        }
        let recording = MatchRecording(
            session: session, choice: .better, quality: quality, liveQuality: live, store: store, apiUrl: platform.url,
            retryWhenFull: retryWhenFull, freeSpace: freeSpace
        )
        await mixer.addOutput(recording.recorder)
        recording.start()
        return recording
    }

    private func wait(_ seconds: Double) async { try? await Task.sleep(for: .seconds(seconds)) }

    private func media(_ id: String) -> [String] {
        (FileManager.default.enumerator(atPath: store.folder(id).path)?.allObjects as? [String] ?? [])
            .filter { $0.hasSuffix(".m4s") }.sorted()
    }

    private func damage(_ id: String, _ names: String..., with data: Data = Data()) throws {
        for name in names { try data.write(to: store.url(name, of: id)) }
    }

    // MARK: - 1. What describes the match is damaged

    func testADamagedDescriptionIsReadFromTheOneBefore() throws {
        let id = try TestRecording.make(in: store, apiUrl: platform.url, clips: [(1, 5)], isFinished: false)
        store.update(id) { $0.manifest.events.append(.init(id: "last", type: .drop, at: Date())) }
        try damage(id, "recording.json", with: Data(repeating: 0, count: 4000))
        restart()
        XCTAssertEqual(store[id]?.manifest.parts.first?.pieces.count, 6)
        XCTAssertEqual(store[id]?.manifest.events.map(\.id), ["clip0"])
        // Written down again, with the good one never replaced by the bad one.
        for name in ["recording.json", "recording.backup.json"] where FileManager.default.fileExists(atPath: store.url(name, of: id).path) {
            let data = try Data(contentsOf: store.url(name, of: id))
            XCTAssertNoThrow(try RecordingManifest.decoder.decode(StoredRecording.self, from: data), name)
        }
        restart()
        XCTAssertEqual(store[id]?.manifest.parts.first?.pieces.count, 6)
    }

    /// Both are gone. The pieces are the match.
    func testTheMatchIsPutTogetherFromItsPieces() async throws {
        let filmed = await film(.test(streamId: "ab12cd34"))
        await wait(12)
        filmed.pause(.period)
        await wait(1)
        let before = try XCTUnwrap(store[filmed.id]?.manifest)
        match.begin(.test(streamId: "ab12cd34"), apiUrl: platform.url)
        match.setRecording(filmed.id)
        try damage(filmed.id, "recording.json", "recording.backup.json", with: Data("{".utf8))

        restart()
        let found = try XCTUnwrap(store[filmed.id])
        XCTAssertFalse(found.isFinished)
        XCTAssertEqual(found.apiUrl, platform.url)
        XCTAssertEqual(found.manifest.team, "Hemmalaget")
        XCTAssertEqual(found.manifest.streamIds, ["ab12cd34"])
        XCTAssertEqual(found.manifest.mode, .live)
        XCTAssertEqual(found.manifest.parts.map(\.n), [1])
        let (part, was) = (found.manifest.parts[0], before.parts[0])
        XCTAssertEqual(part.pieces.map(\.bytes), was.pieces.map(\.bytes))
        XCTAssertEqual(part.initBytes, was.initBytes)
        for (a, b) in zip(part.pieces, was.pieces) {
            XCTAssertEqual(a.start, b.start, accuracy: 0.01)
            XCTAssertEqual(a.duration, b.duration, accuracy: 0.05)
        }
        XCTAssertEqual(part.startedAt.timeIntervalSince(was.startedAt), 0, accuracy: 1.5)
        XCTAssertNotNil(StreamQuality(rawValue: part.quality))

        // Gone on with, uploaded and deleted: every piece has reached the platform.
        await mixer.removeOutput(filmed.recorder)
        var session = MatchSession.test(streamId: "ab12cd34")
        session.continuesRecordingId = filmed.id
        let again = await film(session)
        XCTAssertEqual(again.id, filmed.id)
        await wait(3)
        await again.finish()
        XCTAssertEqual(store[filmed.id]?.manifest.parts.map(\.n), [1, 2])
        let all = Set(media(filmed.id))
        let up = uploader()
        up.kick()
        await eventually("uppe") { self.store[filmed.id]?.status?.state == .processing }
        XCTAssertTrue(all.isSubset(of: platform.puts))
        platform.setState("done", of: filmed.id)
        up.uploadNow()
        await up.settle()
        XCTAssertEqual(media(filmed.id), [])
        XCTAssertEqual(store[filmed.id]?.upload?.leftBytes, nil)
    }

    /// Written by an app that did not know of a field, or that knew another value of it.
    func testFieldsThatAreMissingOrUnknownHideNothing() throws {
        let id = try TestRecording.make(in: store, apiUrl: platform.url)
        let file = store.url("recording.json", of: id)
        var json = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any])
        json["uploaded"] = nil
        json["isFinished"] = nil
        json["status"] = ["state": "something new"]
        var manifest = json["manifest"] as! [String: Any]
        for key in ["version", "events", "cameraName", "matchDate"] { manifest[key] = nil }
        json["manifest"] = manifest
        try JSONSerialization.data(withJSONObject: json).write(to: file)
        try? FileManager.default.removeItem(at: store.url("recording.backup.json", of: id))
        restart()
        let found = try XCTUnwrap(store[id])
        XCTAssertTrue(found.isFinished, "the manifest says so")
        XCTAssertEqual(found.uploaded, [])
        XCTAssertNil(found.status)
        XCTAssertEqual(found.manifest.parts[0].pieces.count, 6)
    }

    /// "Fortsätt" when the first half cannot be read now: the second gets a folder of its own.
    func testNothingIsWrittenOverARecordingThatCannotBeRead() async throws {
        let id = try TestRecording.make(in: store, apiUrl: platform.url, isFinished: false)
        let folder = store.folder(id).path
        try FileManager.default.setAttributes([.posixPermissions: 0], ofItemAtPath: folder)
        defer { try? FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: folder) }
        restart()
        XCTAssertTrue(store.recordings.isEmpty)
        var session = MatchSession.test(streamId: "ab12cd34")
        session.continuesRecordingId = id
        let second = MatchRecording(session: session, choice: .better, store: store, apiUrl: platform.url)
        XCTAssertNotEqual(second.id, id)
        XCTAssertThrowsError(try store.add(StoredRecording(manifest: XCTUnwrap(second.manifest).renamed(id), apiUrl: "x")))

        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: folder)
        XCTAssertEqual(store.reload(), [id])
        XCTAssertEqual(store[id]?.manifest.parts[0].pieces.count, 6)
        XCTAssertThrowsError(try store.add(StoredRecording(manifest: XCTUnwrap(second.manifest).renamed(id), apiUrl: "x")))
        XCTAssertEqual(store[id]?.manifest.parts[0].pieces.count, 6)
    }

    /// The platform is done, but here is a piece it was never told about.
    func testOnlyWhatThePlatformHasIsDeleted() async throws {
        let id = try TestRecording.make(in: store, apiUrl: platform.url)
        let stray = store.url("p7/00001.m4s", of: id)
        try FileManager.default.createDirectory(at: stray.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data(count: 5_000_000).write(to: stray)
        let up = uploader()
        up.kick()
        await eventually("uppe") { self.store[id]?.status?.state == .processing }
        platform.setState("done", of: id)
        up.uploadNow()
        await up.settle()
        XCTAssertEqual(media(id), ["p7/00001.m4s"])
        let left = try XCTUnwrap(store[id])
        XCTAssertEqual(left.bytesOnPhone, 5_000_000)
        XCTAssertFalse(left.isSafeToDelete)
        let words = RecordingWords.of(left, .init(apiUrl: platform.url))
        XCTAssertEqual(words.tone, .warning)
        XCTAssertTrue(words.text.hasPrefix("5 MB av inspelningen ligger kvar"), words.text)
        // Not after a week either.
        store.update(id) { $0.note { $0.filesDeletedAt = Date().addingTimeInterval(-30 * 24 * 3600) } }
        restart()
        uploader().start()
        XCTAssertEqual(media(id), ["p7/00001.m4s"])
    }

    // MARK: - 2. It cannot be written down

    func testTheFirstSaveFails() async throws {
        let recording = MatchRecording(session: .test(streamId: nil), choice: .better, quality: .high, store: store, apiUrl: platform.url)
        // Nothing can be written where the description should be.
        let block = store.url("recording.json", of: recording.id)
        try FileManager.default.createDirectory(at: block.appendingPathComponent("x"), withIntermediateDirectories: true)
        _ = await film(.test(streamId: nil))
        await mixer.addOutput(recording.recorder)
        recording.start()
        await wait(3)
        XCTAssertTrue(recording.isRecording)
        XCTAssertNil(store[recording.id], "not in the list before it is on disk")
        recording.clip("star", team: "own")
        try FileManager.default.removeItem(at: block)
        await eventually("sparad med nästa bit") { self.store[recording.id] != nil }
        await recording.finish()
        let saved = try XCTUnwrap(RecordingStore(root: root)[recording.id])
        XCTAssertTrue(saved.isFinished)
        XCTAssertEqual(saved.manifest.events.map(\.id), ["star"])
        XCTAssertEqual(saved.manifest.files.map(\.name).filter { $0.hasSuffix("m4s") }, media(recording.id))
        XCTAssertGreaterThan(media(recording.id).count, 0)
    }

    func testItCanNeverBeWrittenDown() async throws {
        let recording = MatchRecording(session: .test(streamId: nil), choice: .better, quality: .high, store: store, apiUrl: platform.url)
        let block = store.url("recording.json", of: recording.id)
        try FileManager.default.createDirectory(at: block.appendingPathComponent("x"), withIntermediateDirectories: true)
        _ = await film(.test(streamId: nil))
        await mixer.addOutput(recording.recorder)
        recording.start()
        await wait(3)
        await recording.finish()
        XCTAssertEqual(media(recording.id), ["p1/00001.m4s"], "Stopp deletes nothing")
        XCTAssertEqual(store[recording.id]?.isFinished, true, "and it is in the list")
        // As soon as it can be, it is.
        try FileManager.default.removeItem(at: block)
        store.saveUnsaved()
        XCTAssertEqual(RecordingStore(root: root)[recording.id]?.isFinished, true)
    }

    // MARK: - 3. A full phone

    /// The folder cannot be written in, as when the phone is full, and then it can.
    func testGoesOnWhenThereIsRoomAgain() async throws {
        let free = Box<Int64?>(0)
        let recording = await film(.test(streamId: nil), freeSpace: { free.value })
        await wait(2)
        recording.ranOutForTest()
        XCTAssertTrue(recording.isFull)
        XCTAssertEqual(recording.trouble, .full)
        await wait(2.5)
        XCTAssertFalse(recording.isRecording, "there is no room yet")
        XCTAssertEqual(recording.trouble, .full)
        // The warning follows the recording, also when the phone says there is room.
        var warnings = PhoneWarnings()
        let load = FilmingLoad(isLive: false, recordingBytesPerSecond: 1, hasRunOut: recording.hasRunOut)
        XCTAssertEqual(warnings.update(PhoneReading(freeBytes: 50_000_000_000), load)?.level, 3)
        free.value = 20_000_000_000
        await eventually("spelar in igen") { recording.isRecording }
        XCTAssertTrue(recording.isFull, "until a piece has fitted")
        await eventually("en bit fick plats") { !recording.isFull && recording.trouble == nil }
        await recording.finish()
        XCTAssertEqual(store[recording.id]?.manifest.parts.map(\.ended), [.space, .stop])
    }

    func testAFullPhoneIsToldAboutEachTime() {
        var warnings = PhoneWarnings()
        let load = FilmingLoad(isLive: true, recordingBytesPerSecond: 640_000)
        let full = warnings.update(PhoneReading(freeBytes: 1), load)
        warnings.close(full!)
        XCTAssertNil(warnings.update(PhoneReading(freeBytes: 1), load))
        _ = warnings.update(PhoneReading(freeBytes: 90_000_000_000), load)
        XCTAssertEqual(warnings.update(PhoneReading(freeBytes: 1), load)?.level, 3)
    }

    // MARK: - 4. Nobody opens the app

    /// iOS starts the app for an upload the day after a crash. The start screen is never shown.
    func testAMatchLeftOpenIsEndedAndUploadedWithoutTheStartScreen() async throws {
        let started = Date().addingTimeInterval(-13 * 3600)
        let id = try TestRecording.make(in: store, apiUrl: platform.url, streamIds: ["s1"], isFinished: false, startedAt: started)
        match.begin(.test(streamId: "s1"), apiUrl: platform.url, now: started)
        match.setRecording(id)
        restart()
        let up = uploader()
        up.start()
        await eventually("uppe") { self.store[id]?.status?.state == .processing }
        XCTAssertEqual(platform.manifests[id]?.final, true)
    }

    func testAMatchThatMayGoOnIsLeftOpen() async throws {
        let id = try TestRecording.make(in: store, apiUrl: platform.url, streamIds: ["s1"], isFinished: false)
        match.begin(.test(streamId: "s1"), apiUrl: platform.url, now: Date().addingTimeInterval(-3600))
        restart()
        let up = uploader()
        up.start()
        await up.settle()
        XCTAssertEqual(store[id]?.isFinished, false)
        // The same run of the app, the next day.
        up.finishForgotten(now: Date().addingTimeInterval(12 * 3600))
        XCTAssertEqual(store[id]?.isFinished, true)
    }

    /// iOS starts the app before the phone has been unlocked after a restart.
    func testStartedBeforeThePhoneWasUnlocked() async throws {
        let id = try TestRecording.make(in: store, apiUrl: platform.url, isFinished: false)
        let goesOn = try TestRecording.make(in: store, apiUrl: platform.url, streamIds: ["s1"], isFinished: false)
        for id in [id, goesOn] {
            try FileManager.default.setAttributes([.posixPermissions: 0], ofItemAtPath: store.folder(id).path)
        }
        restart()
        XCTAssertTrue(store.recordings.isEmpty)
        let up = uploader()
        up.start()
        await up.settle()

        for id in [id, goesOn] {
            try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: store.folder(id).path)
        }
        MatchInProgress(defaults: defaults).begin(.test(streamId: "s1"), apiUrl: platform.url)
        up.protectedDataAvailable()
        XCTAssertEqual(store[id]?.isFinished, true)
        XCTAssertEqual(store[goesOn]?.isFinished, false)
        await eventually("uppe") { self.store[id]?.status?.state == .processing }
    }

    func testTheClubIsReadAgainWhenThePhoneIsUnlocked() {
        let locked = temporaryDefaults()
        let club = Club(defaults: locked)
        XCTAssertFalse(club.supportsRecordings)
        locked.set(["recordings"], forKey: "courtside_platform_features")
        locked.set(true, forKey: "courtside_allow_copies")
        club.reload()
        XCTAssertTrue(club.supportsRecordings)
        XCTAssertTrue(club.allowsCopies)
    }

    func testTheReminderIsMadeWhenTheFilmingStartsAndMovedWhenItEnds() async throws {
        let reminders = UploadReminders(center: center)
        let started = Date()
        let id = try TestRecording.make(in: store, apiUrl: platform.url, isFinished: false, startedAt: started)
        reminders.sync(store.recordings, now: started)
        await reminders.settle()
        XCTAssertEqual(Set(center.requests.map(\.identifier)), ["recording-\(id)-6h", "recording-\(id)-daily"])
        store.finish(id, at: started.addingTimeInterval(7200))
        reminders.sync(store.recordings, now: started)
        await reminders.settle()
        XCTAssertEqual(center.requests.count, 2)
        let first = center.requests.first { $0.identifier.hasSuffix("6h") }?.trigger as? UNTimeIntervalNotificationTrigger
        XCTAssertEqual(try XCTUnwrap(first).timeInterval, 8 * 3600, accuracy: 2)
    }

    // MARK: - 11. Numbers

    /// Something is in the way of the part, as a writer that fails again and again.
    func testAPartThatGaveNothingGivesItsNumberBack() async throws {
        let recording = MatchRecording(session: .test(streamId: nil), choice: .better, quality: .high, store: store, apiUrl: platform.url)
        let block = store.url("p1", of: recording.id)
        try FileManager.default.createDirectory(at: store.folder(recording.id), withIntermediateDirectories: true)
        try Data("x".utf8).write(to: block)
        _ = await film(.test(streamId: nil))
        await mixer.addOutput(recording.recorder)
        recording.start()
        await eventually("misslyckas") { recording.trouble == .failed }
        await wait(6)
        XCTAssertEqual(recording.trouble, .failed)
        try FileManager.default.removeItem(at: block)
        await eventually("spelar in") { recording.isRecording }
        await wait(1)
        await recording.finish()
        XCTAssertEqual(store[recording.id]?.manifest.parts.map(\.n), [1])
    }

    // MARK: - 13. Quality

    func testNeverWorseThanTheBroadcast() async throws {
        let recording = MatchRecording(
            session: .test(streamId: "s"), choice: .better, quality: .low, liveQuality: .high, store: store, apiUrl: platform.url
        )
        XCTAssertEqual(recording.quality, .high)
        XCTAssertFalse(recording.isBetterThanLive)
        XCTAssertFalse(recording.canBeLighter)
        recording.stopBroadcasting()
        XCTAssertEqual(recording.quality, .high, "not changed in the middle of a match")
    }

    // MARK: - 5. What the screen says

    func testSaysWhenNothingIsRecorded() async throws {
        // No camera at all.
        let recording = MatchRecording(session: .test(streamId: nil), choice: .better, quality: .high, store: store, apiUrl: platform.url)
        recording.start()
        XCTAssertEqual(RecordingWords.badge(isRecording: recording.isRecording, trouble: recording.trouble), "STARTAR")
        await eventually("ingen bild") { recording.trouble == .noPicture }
        XCTAssertEqual(RecordingWords.badge(isRecording: recording.isRecording, trouble: recording.trouble), "SPELAR INTE IN")
        XCTAssertTrue(RecordingWords.trouble(.noPicture).hasPrefix("Matchen spelas inte in."))
        recording.pause(.period)
        XCTAssertNil(recording.trouble, "nothing is expected in a pause")
        recording.resume()
        recording.setFull(true)
        XCTAssertEqual(recording.trouble, .full)
        recording.setFull(false)
        XCTAssertNil(recording.trouble)
        await recording.finish()
        XCTAssertTrue(store.recordings.isEmpty)
    }

    // MARK: - 14. Background time

    func testTimeInTheBackgroundIsGivenBackWhenItRunsOut() {
        var runsOut: (() -> Void)?
        var given: [Int] = []
        let time = BackgroundTime("x", ask: { _, expired in runsOut = expired; return .init(rawValue: 7) }, giveBack: { given.append($0.rawValue) })
        runsOut?()
        XCTAssertEqual(given, [7])
        time.end()
        XCTAssertEqual(given, [7], "once")
    }
}

private extension RecordingManifest {
    func renamed(_ id: String) -> RecordingManifest {
        RecordingManifest(
            recordingId: id, mode: mode, streamIds: streamIds, cameraName: cameraName, team: team, opponent: opponent,
            matchDate: matchDate, startedAt: startedAt, parts: [], events: []
        )
    }
}
