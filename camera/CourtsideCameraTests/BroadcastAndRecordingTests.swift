import AVFoundation
import HaishinKit
import SwiftUI
import XCTest
@testable import CourtsideCamera

/// Broadcast and local recording at the same time, through the same service the
/// app uses. Needs an RTMP server, see SyncedStartTests.swift:
///
///     ffmpeg -listen 1 -i rtmp://127.0.0.1:19350/live/sync -c copy live.flv
///     TEST_RUNNER_RECORDER_RTMP_PORT=19350 TEST_RUNNER_RECORDER_OUT=/tmp/out xcodebuild test ...
///
/// The choice for the recording is changed ten times. live.flv must have every
/// frame all the same, and sound and picture in sync. TEST_RUNNER_RECORDER_STILL=1
/// leaves the recording off all the time, to compare with.
@MainActor
final class BroadcastAndRecordingTests: XCTestCase {
    func testTenChangesWhileBroadcasting() async throws {
        let environment = ProcessInfo.processInfo.environment
        guard let port = environment["RECORDER_RTMP_PORT"] else { throw XCTSkip("Needs RECORDER_RTMP_PORT") }
        let isStill = environment["RECORDER_STILL"] != nil
        let root = URL(fileURLWithPath: environment["RECORDER_OUT"] ?? NSTemporaryDirectory()).appendingPathComponent("broadcast")
        try? FileManager.default.removeItem(at: root)
        let store = RecordingStore(root: root)

        let service = StreamService()
        let session = MatchSession.test(streamId: "sync", rtmpUrl: "rtmp://127.0.0.1:\(port)/live/sync")
        let recording = MatchRecording(session: session, choice: isStill ? .off : .better, quality: .high, liveQuality: .low, store: store, apiUrl: "")
        service.onLink = { link in if link == .live { recording.wentLive() } }
        await service.mixer.addOutput(recording.recorder)
        await service.mixer.startRunning()
        recording.start()
        let camera = SyntheticCamera(mixer: service.mixer, videoDelay: 1)
        await camera.run()
        try await Task.sleep(for: .seconds(1.5))
        await service.start(rtmpUrl: session.stream!.rtmpUrl, streamId: "sync")
        XCTAssertTrue(service.isConnected)
        try await Task.sleep(for: .seconds(5))
        for choice in [RecordingChoice.sameAsLive, .off, .better, .off, .sameAsLive, .better, .off, .better, .sameAsLive, .better] {
            if !isStill { recording.choose(choice) }
            try await Task.sleep(for: .seconds(3))
        }
        XCTAssertTrue(service.isConnected)
        await recording.finish()
        await service.cleanup()
        await camera.stop()
        if isStill { return }
        let parts = try XCTUnwrap(store[recording.id]?.manifest.parts)
        XCTAssertEqual(parts.map(\.ended), [.quality, .off, .off, .quality, .off, .quality, .quality, .stop])
    }
}
