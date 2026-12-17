import AVFoundation
import HaishinKit
import XCTest
@testable import CourtsideCamera

/// A whole match on the phone, from the buttons to the manifest and the files.
@MainActor
final class MatchRecordingTests: XCTestCase {
    private var root: URL!
    private var store: RecordingStore!
    private var mixer: MediaMixer!
    private var camera: SyntheticCamera!

    override func setUp() async throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        store = RecordingStore(root: root)
        mixer = MediaMixer(captureSessionMode: .manual)
        await mixer.startRunning()
        camera = SyntheticCamera(mixer: mixer, videoDelay: 0.3, width: 1280, height: 720)
        await camera.run()
    }

    override func tearDown() async throws {
        await camera.stop()
        await mixer.stopRunning()
        try? FileManager.default.removeItem(at: root)
    }

    private var live: MatchSession { .test(streamId: "ab12cd34") }

    private func make(_ session: MatchSession, choice: RecordingChoice = .better) async -> MatchRecording {
        let recording = MatchRecording(
            session: session, choice: choice, quality: .high, liveQuality: .low,
            store: store, apiUrl: "https://club.test"
        )
        await mixer.addOutput(recording.recorder)
        recording.start()
        return recording
    }

    private func wait(_ seconds: Double) async { try? await Task.sleep(for: .seconds(seconds)) }

    private func checkFiles(_ manifest: RecordingManifest, file: StaticString = #filePath, line: UInt = #line) throws {
        for (name, bytes) in manifest.files {
            let attributes = try FileManager.default.attributesOfItem(atPath: store.url(name, of: manifest.recordingId).path)
            XCTAssertEqual(attributes[.size] as? Int, bytes, name, file: file, line: line)
        }
    }

    /// "Sluta sända, fortsätt spela in" from the button to a crash, and back (#301, #262).
    func testTheSwitchToRecordingOnlySurvivesACrash() async throws {
        let platform = try FakePlatform()
        defer { platform.close() }
        let api = APIService(credentials: { PairingCredentials(apiUrl: platform.url, token: "token", clubName: "Klubben") })
        let defaults = temporaryDefaults()
        let match = MatchInProgress(defaults: defaults)
        let outbox = EventOutbox(file: root.appendingPathComponent("outbox.json"), api: api, match: match, keepsItems: { true })
        let notice = RecordingOnlyNotice(api: api)
        let change: (StreamView.Change) -> Void = { MatchScreen.follow($0, match: match, notice: notice) }

        let recording = await make(live)
        recording.onKept = { change(.recording(recording.id)) }
        match.begin(live, apiUrl: platform.url)
        await wait(2)
        XCTAssertEqual(match.match?.recordingId, recording.id)

        // The network is gone, which is why the photographer does it.
        platform.isDown = true
        var whileHangingUp: MatchInProgress.Match?
        await StreamView.stopBroadcasting(recording, outbox: outbox, onChange: change) {
            whileHangingUp = MatchInProgress(defaults: defaults).match
        }
        XCTAssertNotNil(whileHangingUp, "a crash while the broadcast is being stopped")
        XCTAssertNil(whileHangingUp?.streamId)
        XCTAssertEqual(outbox.items.map(\.action), [.stop])
        platform.isDown = false
        await outbox.flush()
        XCTAssertTrue(platform.lines().contains("DELETE /api/streams/ab12cd34"))

        let saved = try XCTUnwrap(MatchInProgress(defaults: defaults).unfinished(apiUrl: platform.url))
        XCTAssertNil(saved.streamId)
        XCTAssertEqual(saved.recordingId, recording.id)

        // A crash, once there is a whole piece to keep. The match goes on in the
        // same recording, without a broadcast.
        await wait(11)
        await recording.recorder.settle()
        store = RecordingStore(root: root)
        var session = live
        session.stream = nil
        session.continuesRecordingId = saved.recordingId
        session.isContinuation = true
        let again = await make(session)
        match.begin(session, apiUrl: platform.url)
        XCTAssertEqual(match.match?.recordingId, recording.id)
        await wait(2)
        await again.finish()
        let manifest = try XCTUnwrap(store[recording.id]?.manifest)
        XCTAssertEqual(manifest.mode, .live, "there is a broadcast to mend")
        XCTAssertEqual(manifest.streamIds, ["ab12cd34"])
        XCTAssertGreaterThanOrEqual(manifest.parts.count, 2)
        XCTAssertTrue(manifest.final)
        try checkFiles(manifest)
        notice.end()

        // The result is asked for by the recording, and belongs to the broadcast.
        platform.forget()
        _ = await MatchResult.save(matchId: recording.id, home: 4, away: 2, outbox: outbox, store: store)
        XCTAssertEqual(platform.lines(), ["PUT /api/vod/ab12cd34/result"])
        XCTAssertEqual(store[recording.id]?.manifest.events.last?.type, .result)
    }

    /// A match left open is over when its last picture was taken (#262).
    func testAMatchLeftOpenEndsWhenItWasLastFilmed() async throws {
        let started = Date().addingTimeInterval(-26 * 3600)
        let id = try TestRecording.make(in: store, apiUrl: "https://club.test", isFinished: false, startedAt: started)
        let part = try XCTUnwrap(store[id]?.manifest.parts.last)
        store.finishLeftOver(id)
        XCTAssertEqual(store[id]?.manifest.endedAt, part.startedAt.addingTimeInterval(60))
        XCTAssertEqual(store[id]?.manifest.final, true)
    }

    /// Two pauses, a change of camera, a lost network and a star: one recording (#274).
    func testAMatchBecomesOneRecording() async throws {
        let recording = await make(live)
        recording.wentLive()
        await wait(3)
        recording.clip("star-1", team: "own")
        let pressed = LocalRecorder.now
        recording.setTeam("opponent", ofClip: "star-1")
        recording.lostConnection()
        await wait(2)
        recording.wentLive()
        recording.pause(.timeout)
        await wait(1.5)
        XCTAssertFalse(recording.isRecording)
        recording.resume()
        // Before the first, late picture of the new part has arrived.
        await wait(0.15)
        recording.clip("star-2", team: "own")
        await wait(2)
        await recording.changeCamera { await wait(0.5) }
        await wait(2)
        recording.pause(.period)
        await wait(1)
        recording.clip("star-3", team: "own")
        recording.resume()
        await wait(2)

        let announced = expectation(forNotification: Notification.Name("courtside.recordingFinished"), object: recording.id)
        await recording.finish()
        await fulfillment(of: [announced], timeout: 2)

        let stored = try XCTUnwrap(store[recording.id])
        let manifest = stored.manifest
        XCTAssertTrue(stored.isFinished)
        XCTAssertTrue(manifest.final)
        XCTAssertNotNil(manifest.endedAt)
        XCTAssertEqual(stored.apiUrl, "https://club.test")
        XCTAssertEqual(manifest.parts.map(\.n), [1, 2, 3, 4])
        XCTAssertEqual(manifest.parts.map(\.ended), [.pause, .camera, .pause, .stop])
        XCTAssertEqual(manifest.parts.map(\.quality), Array(repeating: "high", count: 4))
        XCTAssertEqual(manifest.events.map(\.type), [.live, .clip, .drop, .live, .pause, .resume, .clip, .pause, .clip, .resume])
        XCTAssertEqual(manifest.streamIds, ["ab12cd34"])
        XCTAssertEqual(manifest.liveQuality, "low")
        XCTAssertEqual(manifest.mode, .live)

        let first = manifest.events[1]
        XCTAssertEqual(first.team, "opponent")
        XCTAssertEqual(first.part, 1)
        let position = try XCTUnwrap(recording.recorder.position(at: pressed))
        XCTAssertEqual(try XCTUnwrap(first.offset), position.offset, accuracy: 0.05)
        XCTAssertEqual(manifest.parts[0].startedAt.timeIntervalSince(first.at) + first.offset!, 0, accuracy: 0.05)
        XCTAssertEqual(manifest.events[6].part, 2)
        XCTAssertEqual(try XCTUnwrap(manifest.events[6].offset), 0.2, accuracy: 0.1)
        // Pressed during a pause: nothing was being recorded.
        XCTAssertNil(manifest.events[8].part)
        XCTAssertNil(manifest.events[8].offset)
        try checkFiles(manifest)
        // The lost network left no hole.
        XCTAssertEqual(manifest.parts[0].duration, 5, accuracy: 0.6)
        // What another start of the app would see.
        let again = try XCTUnwrap(RecordingStore(root: root)[recording.id])
        XCTAssertEqual(again.manifest.parts.map(\.pieces), manifest.parts.map(\.pieces))
        XCTAssertEqual(again.manifest.events.map(\.id), manifest.events.map(\.id))
        XCTAssertTrue(again.isFinished)
    }

    /// The app is killed while recording: the pieces are all there is.
    func testAfterACrash() async throws {
        let recording = await make(live)
        await wait(12)
        recording.clip("star", team: "own")
        await wait(0.2)
        XCTAssertEqual(store[recording.id]?.manifest.parts.first?.pieces.count, 1)
        // As if the app had died between writing the piece and noting it.
        store.update(recording.id) {
            $0.manifest.parts[0].pieces = []
            $0.manifest.parts[0].initBytes = 0
        }
        let whole = try XCTUnwrap(recording.manifest)
        XCTAssertNil(whole.parts[0].ended)

        let restarted = RecordingStore(root: root)
        let stored = try XCTUnwrap(restarted[recording.id])
        XCTAssertFalse(stored.isFinished, "the match can be gone on with")
        XCTAssertEqual(stored.manifest.parts[0].ended, .crash)
        XCTAssertEqual(stored.manifest.parts[0].pieces.count, 1)
        let piece = try XCTUnwrap(stored.manifest.parts[0].pieces.first)
        XCTAssertEqual(piece.start, PartWriter.leadIn, accuracy: 0.001)
        XCTAssertEqual(piece.duration, 10, accuracy: 0.05)
        XCTAssertGreaterThan(stored.manifest.parts[0].initBytes, 0)
        XCTAssertEqual(stored.manifest.events.map(\.id), ["star"])

        // Half a piece is not taken in.
        let half = restarted.url(RecordingManifest.pieceFile(part: 1, piece: 2), of: recording.id)
        try Data(contentsOf: restarted.url(RecordingManifest.pieceFile(part: 1, piece: 1), of: recording.id)).prefix(100_000).write(to: half)
        restarted.update(recording.id) { $0.manifest.parts[0].ended = nil }
        XCTAssertEqual(RecordingStore(root: root)[recording.id]?.manifest.parts[0].pieces.count, 1)

        await recording.finish()
    }

    /// The match left behind by a crash is ended when another one is filmed.
    func testAnotherMatchEndsTheOneBefore() async throws {
        let first = await make(live)
        await wait(2)
        first.pause(.period)
        await wait(1)
        let second = await make(live)
        XCTAssertEqual(store[first.id]?.isFinished, true)
        await second.finish()
    }

    /// "Fortsätt matchen": the same recording, with a new part and the new stream.
    func testGoesOnWithAMatch() async throws {
        var session = live
        let first = await make(session)
        await wait(2)
        first.pause(.period)
        await wait(1)
        await mixer.removeOutput(first.recorder)

        store = RecordingStore(root: root)
        session = .test(streamId: "ef56")
        session.continuesRecordingId = first.id
        let second = await make(session)
        await wait(2)
        await second.finish()
        let manifest = try XCTUnwrap(store[first.id]?.manifest)
        XCTAssertEqual(manifest.streamIds, ["ab12cd34", "ef56"])
        XCTAssertEqual(manifest.parts.map(\.n), [1, 2])
        XCTAssertEqual(manifest.parts.map(\.ended), [.pause, .stop])
        XCTAssertEqual(manifest.events.map(\.type), [.pause, .resume])
        try checkFiles(manifest)
    }

    func testChangingChoices() async throws {
        let recording = await make(live, choice: .off)
        recording.wentLive()
        await wait(1)
        XCTAssertFalse(recording.isRecording)
        XCTAssertTrue(store.recordings.isEmpty, "nothing is left on the phone for nothing")
        recording.choose(.better)
        await wait(2)
        XCTAssertTrue(recording.isRecording)
        XCTAssertTrue(recording.canBeLighter)
        recording.choose(.sameAsLive)
        await wait(2)
        XCTAssertFalse(recording.canBeLighter)
        recording.choose(.off)
        await wait(1)
        await recording.finish()
        let manifest = try XCTUnwrap(store[recording.id]?.manifest)
        XCTAssertEqual(manifest.parts.map(\.quality), ["high", "low"])
        XCTAssertEqual(manifest.parts.map(\.ended), [.quality, .off])
        XCTAssertEqual(manifest.events.map(\.type), [.live])
    }

    func testCaptureIsReadyForHigherQualityWhenLiveIs720p() async throws {
        await camera.stop()
        camera = SyntheticCamera(mixer: mixer, videoDelay: 0.3, width: 1920, height: 1080)
        await camera.run()
        let recording = await make(live, choice: .off)
        XCTAssertEqual(recording.captureQuality, .high)
        recording.choose(.sameAsLive)
        XCTAssertEqual(recording.captureQuality, .high)
        await wait(2)
        recording.choose(.better)
        await wait(2)
        await recording.finish()
        let manifest = try XCTUnwrap(store[recording.id]?.manifest)
        XCTAssertEqual(manifest.liveQuality, "low")
        XCTAssertEqual(manifest.parts.count, 2)
        for part in manifest.parts {
            var data = try Data(contentsOf: store.url(RecordingManifest.initFile(part: part.n), of: recording.id))
            data.append(try Data(contentsOf: store.url(RecordingManifest.pieceFile(part: part.n, piece: 1), of: recording.id)))
            let url = root.appendingPathComponent("part-\(part.n).mp4")
            try data.write(to: url)
            let tracks = try await AVURLAsset(url: url).loadTracks(withMediaType: .video)
            let size = try await XCTUnwrap(tracks.first).load(.naturalSize)
            XCTAssertEqual(size, part.n == 1 ? StreamQuality.low.videoSize : StreamQuality.high.videoSize)
        }
        XCTAssertTrue(PicturePanel.name(.high, cameraHeight: 720).contains("720p"))
        XCTAssertFalse(PicturePanel.name(.high, cameraHeight: 720).contains("1080p"))
    }

    func testReplayNoticeRequiresAnActualLocalPiece() async throws {
        let empty = MatchRecording(session: .test(streamId: nil), store: store)
        empty.whenRecordedLocally { XCTFail("No camera permission, no promise") }
        empty.start()
        await empty.finish()
        XCTAssertTrue(store.recordings.isEmpty)

        let filming = await make(.test(streamId: nil))
        var promises = 0
        filming.whenRecordedLocally { promises += 1 }
        await wait(2)
        XCTAssertTrue(filming.isRecording)
        XCTAssertEqual(promises, 0, "An open writer is not yet a file")
        filming.setFull(true)
        await eventually("a usable piece survives the interruption") { promises == 1 }
        await filming.finish()
        XCTAssertTrue(store[filming.id]?.hasFiles == true)
        XCTAssertEqual(promises, 1)
    }

    func testStoppedBroadcastCannotBeResumedByALateReply() async throws {
        let recording = await make(live)
        let stream = try XCTUnwrap(recording.session.stream)
        XCTAssertTrue(StreamView.canResume(recording, stream: stream))
        let pending = Task {
            try? await Task.sleep(for: .seconds(5))
            return StreamView.canResume(recording, stream: stream)
        }
        pending.cancel()
        let allowed = await pending.value
        XCTAssertFalse(allowed, "A final stop cancels the wait")
        recording.stopBroadcasting()
        XCTAssertFalse(StreamView.canResume(recording, stream: stream))
        await wait(2)
        await recording.finish()
        XCTAssertTrue(store[recording.id]?.hasFiles == true)
    }

    func testNothingRecordedLeavesNothing() async throws {
        let recording = await make(live, choice: .off)
        recording.clip("star", team: nil)
        await wait(0.5)
        await recording.finish()
        XCTAssertTrue(store.recordings.isEmpty)
    }

    func testAFullPhone() async throws {
        let recording = await make(live)
        await wait(2)
        recording.setFull(true)
        await wait(1)
        XCTAssertFalse(recording.isRecording)
        XCTAssertTrue(recording.isFull)
        recording.setFull(false)
        await wait(2)
        XCTAssertTrue(recording.isRecording)
        await recording.finish()
        XCTAssertEqual(store[recording.id]?.manifest.parts.map(\.ended), [.space, .stop])
    }

    /// Filmed without a network, and a broadcast that is given up (#297, #301).
    func testWithoutABroadcast() async throws {
        let recording = await make(.test(streamId: nil), choice: .off)
        await wait(2)
        recording.choose(.off)
        XCTAssertTrue(recording.isRecording, "there is nothing else to film to")
        await recording.finish()
        var manifest = try XCTUnwrap(store[recording.id]?.manifest)
        XCTAssertEqual(manifest.mode, .local)
        XCTAssertEqual(manifest.streamIds, [])
        XCTAssertNil(manifest.liveQuality)

        let given = await make(live, choice: .off)
        await wait(1)
        given.stopBroadcasting()
        await wait(2)
        XCTAssertTrue(given.isRecording)
        await given.finish()
        manifest = try XCTUnwrap(store[given.id]?.manifest)
        XCTAssertEqual(manifest.mode, .live)
        XCTAssertEqual(manifest.streamIds, ["ab12cd34"])
        XCTAssertEqual(manifest.parts.map(\.quality), ["high"])
    }

    /// Closed in the middle of a pause without a broadcast: still paused afterwards.
    func testStillPausedWithoutABroadcast() async throws {
        let first = await make(.test(streamId: nil))
        await wait(2)
        first.pause(.period)
        await wait(1)
        await mixer.removeOutput(first.recorder)
        store = RecordingStore(root: root)
        var session = MatchSession.test(streamId: nil)
        session.continuesRecordingId = first.id
        let second = await make(session)
        XCTAssertEqual(second.pausedAs, .period)
        await wait(1)
        XCTAssertFalse(second.isRecording)
        second.resume()
        await wait(1.5)
        XCTAssertTrue(second.isRecording)
        await second.finish()
        XCTAssertEqual(store[first.id]?.manifest.parts.map(\.ended), [.pause, .stop])
    }
}

extension MatchSession {
    static func test(streamId: String?, rtmpUrl: String = "rtmp://127.0.0.1:1/live/x") -> MatchSession {
        MatchSession(
            stream: streamId.map {
                StreamInfo(id: $0, name: "Kameran", rtmpUrl: rtmpUrl, hlsUrl: "", createdAt: "", homeTeam: nil, awayTeam: nil, matchId: nil)
            },
            cameraName: "Kameran", team: "Hemmalaget", opponent: "Gästerna"
        )
    }
}
