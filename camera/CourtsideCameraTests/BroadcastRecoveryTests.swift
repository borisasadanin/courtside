import AVFoundation
@testable import HaishinKit
import RTMPHaishinKit
import XCTest
@testable import CourtsideCamera

@MainActor
final class BroadcastRecoveryTests: XCTestCase {
    func testAdaptsAndRecoversWithinTheThermalCeiling() async throws {
        func traffic(_ bytes: Int) -> NetworkMonitorReport {
            NetworkMonitorReport(totalBytesIn: 0, totalBytesOut: bytes, currentQueueBytesOut: 1_000_000,
                                 currentBytesInPerSecond: 0, currentBytesOutPerSecond: bytes)
        }
        let stream = RTMPStream(connection: RTMPConnection())
        try await stream.setAudioSettings(StreamQuality.high.audioCodecSettings)
        for maximum in [5_000_000, 3_000_000] {
            var settings = StreamQuality.high.videoCodecSettings
            settings.bitRate = maximum
            try await stream.setVideoSettings(settings)
            let strategy = BroadcastBitRate(maximum: maximum)
            await strategy.adjustBitrate(.publishInsufficientBWOccured(report: traffic(125_000)), stream: stream)
            settings = await stream.videoSettings
            XCTAssertGreaterThan(settings.bitRate, 0)
            XCTAssertLessThan(settings.bitRate + StreamQuality.high.audioBitRate, 1_000_000)
            for _ in 0..<5 {
                await strategy.adjustBitrate(.publishInsufficientBWOccured(report: traffic(0)), stream: stream)
            }
            settings = await stream.videoSettings
            XCTAssertEqual(settings.frameInterval, VideoCodecSettings.frameInterval05)
            for _ in 0..<180 {
                await strategy.adjustBitrate(.status(report: traffic(750_000)), stream: stream)
            }
            settings = await stream.videoSettings
            XCTAssertEqual(settings.frameInterval, 0)
            XCTAssertEqual(settings.bitRate, maximum)
        }
    }

    func testStoppingDuringConnectionReleasesService() async throws {
        weak var released: StreamService?
        do {
            let service = StreamService()
            released = service
            let connecting = expectation(description: "awaiting platform")
            var ready: CheckedContinuation<String?, Never>?
            service.beforeConnecting = {
                await withCheckedContinuation {
                    ready = $0
                    connecting.fulfill()
                }
            }
            let start = Task { await service.start(rtmpUrl: "rtmp://127.0.0.1:1/live/test", streamId: "test") }
            await fulfillment(of: [connecting], timeout: 2)
            await service.cleanup()
            ready?.resume(returning: nil)
            await start.value
            await service.resumeStream(rtmpUrl: "rtmp://127.0.0.1:1/live/test")
            XCTAssertNil(service.error)
            XCTAssertFalse(service.isConnected)
        }
        for _ in 0..<40 where released != nil { try await Task.sleep(for: .milliseconds(50)) }
        XCTAssertNil(released)
    }

    /// Set TEST_RUNNER_MUTE_RTMP_PORT to also capture the same output using
    /// ffmpeg -listen 1 -i rtmp://127.0.0.1:19350/live/mute -c copy mute.flv
    func testMixerMuteSurvivesFirstBlockAndFormatChange() async throws {
        let service = StreamService()
        let mixer = service.mixer
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let recorder = LocalRecorder(folder: folder) { event in
            if case .failed(_, let error) = event { XCTFail("\(error)") }
        }
        await mixer.addOutput(recorder)
        await mixer.startRunning()
        await service.toggleMute()
        let camera = SyntheticCamera(mixer: mixer, videoDelay: 0.1, width: 640, height: 360)
        await camera.setSound(false)
        recorder.record(.low)
        await camera.run()
        if let port = ProcessInfo.processInfo.environment["MUTE_RTMP_PORT"] {
            await service.start(rtmpUrl: "rtmp://127.0.0.1:\(port)/live/mute", streamId: "mute")
            XCTAssertTrue(service.isConnected)
        }
        let start = LocalRecorder.now
        try await Self.tone(mixer, seconds: 1.5, rate: 48_000)
        try await Self.tone(mixer, seconds: 1.5, rate: 44_100)
        try await Task.sleep(for: .milliseconds(200))
        try await Self.tone(mixer, seconds: 1, rate: 48_000)
        let unmuted = LocalRecorder.now - start
        await service.toggleMute()
        try await Self.tone(mixer, seconds: 1.5, rate: 48_000)
        recorder.close(.stop)
        await recorder.settle()
        await service.cleanup()
        await camera.stop()

        let pieces = try FileManager.default.contentsOfDirectory(at: folder.appendingPathComponent("p1"), includingPropertiesForKeys: nil)
        let files = [folder.appendingPathComponent(RecordingManifest.initFile(part: 1))]
            + pieces.filter { $0.pathExtension == "m4s" }.sorted { $0.path < $1.path }
        let measurement = try await Measurement(files: files)
        XCTAssertEqual(try XCTUnwrap(measurement.tones.first), unmuted, accuracy: 0.4)
    }

    static func tone(_ mixer: MediaMixer, seconds: Double, rate: Double, channels: Int = 1) async throws {
        let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: rate,
                                   channels: AVAudioChannelCount(channels), interleaved: true)!
        let start = LocalRecorder.now
        for block in 0..<Int(seconds * rate / 1024) {
            let time = start + Double(block * 1024) / rate
            let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 1024)!
            buffer.frameLength = 1024
            for i in 0..<1024 {
                let value = Int16(16_000 * sin(2 * .pi * 1000 * Double(block * 1024 + i) / rate))
                for channel in 0..<channels { buffer.int16ChannelData![0][i * channels + channel] = value }
            }
            let when = AVAudioTime(hostTime: AVAudioTime.hostTime(forSeconds: time),
                                   sampleTime: Int64((time * rate).rounded()), atRate: rate)
            try await Task.sleep(for: .seconds(max(0, time - LocalRecorder.now)))
            await mixer.append(buffer, when: when)
        }
    }
}
