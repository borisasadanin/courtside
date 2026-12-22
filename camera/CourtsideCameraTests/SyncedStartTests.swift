import AVFoundation
import HaishinKit
import RTMPHaishinKit
import XCTest
@testable import CourtsideCamera

final class SyncedStartTests: XCTestCase {
    private let block = 1024.0 / 48_000

    /// Feeds sound and a delayed picture in the order they would arrive, and
    /// returns the capture times of the first of each that is sent.
    private func run(
        videoDelay: Double,
        publishAt: Double,
        audioFrom: Double = 0,
        hasAudio: Bool = true
    ) -> (video: Double?, audio: Double?, audioCount: Int) {
        var start = SyncedStart<Double>()
        var events: [(arrival: Double, time: Double, isVideo: Bool)] = []
        for i in 0..<240 { events.append((Double(i) / 30 + videoDelay, Double(i) / 30, true)) }
        if hasAudio {
            var time = audioFrom
            while time < 8 {
                events.append((time + 0.03, time, false))
                time += block
            }
        }
        events.sort { $0.arrival < $1.arrival }

        var video: Double?
        var audio: [Double] = []
        var isPublishing = false
        for event in events {
            if !isPublishing, event.arrival >= publishAt {
                isPublishing = true
                start.publishingStarted()
            }
            if event.isVideo {
                guard case .send(let first) = start.decide(videoTime: event.time, audioDuration: block) else { continue }
                video = video ?? event.time
                audio += first
            } else if start.shouldSend(event.time, time: event.time, duration: block) {
                audio.append(event.time)
            }
        }
        XCTAssertEqual(audio, audio.sorted())
        return (video, audio.first, audio.count)
    }

    func testPictureAndSoundStartTogetherHoweverLateThePictureIs() throws {
        for delay in [0.0, 0.03, 0.1, 0.5, 1, 2] {
            for publishAt in [0.0, 0.2, 2.5] {
                let result = run(videoDelay: delay, publishAt: publishAt)
                let video = try XCTUnwrap(result.video)
                let audio = try XCTUnwrap(result.audio)
                XCTAssertEqual(video, audio, accuracy: block / 2 + 0.0001, "delay \(delay), publish \(publishAt)")
            }
        }
    }

    func testPictureWaitsForSoundThatStartsLater() throws {
        let result = run(videoDelay: 0, publishAt: 0, audioFrom: 0.7)
        XCTAssertEqual(try XCTUnwrap(result.video), 0.7, accuracy: 1.0 / 30 + 0.001)
        XCTAssertEqual(try XCTUnwrap(result.video), try XCTUnwrap(result.audio), accuracy: block)
    }

    func testStartsWithoutAMicrophone() throws {
        let result = run(videoDelay: 0, publishAt: 0, hasAudio: false)
        XCTAssertEqual(try XCTUnwrap(result.video), SyncedStart<Double>.maxWaitForAudio, accuracy: 0.05)
    }

    func testNothingIsSentBeforePublishing() {
        var start = SyncedStart<Double>()
        XCTAssertFalse(start.shouldSend(0, time: 0, duration: block))
        guard case .drop = start.decide(videoTime: 0, audioDuration: block) else { return XCTFail() }
        XCTAssertNil(start.startTime)
    }

    func testKeepsOnlyTheLatestSound() {
        var start = SyncedStart<Double>()
        for i in 0..<10_000 {
            let time = Double(i) * block
            _ = start.shouldSend(time, time: time, duration: block)
        }
        start.publishingStarted()
        let oldest = 9_999 * block - SyncedStart<Double>.maxKept
        guard case .drop = start.decide(videoTime: oldest - 1, audioDuration: block) else { return XCTFail() }
        guard case .send(let audio) = start.decide(videoTime: oldest + 0.1, audioDuration: block) else { return XCTFail() }
        XCTAssertLessThan(Double(audio.count) * block, SyncedStart<Double>.maxKept)
    }

    /// Sends 12 seconds to a real RTMP server with the picture arriving late,
    /// as it does with stabilization. Five seconds in (capture time) there is a
    /// white flash and a tone for half a second. Compare when they start in the
    /// recording:
    ///
    ///     ffmpeg -listen 1 -i rtmp://127.0.0.1:19350/live/sync -c copy sync.flv
    ///     TEST_RUNNER_SYNC_RTMP_PORT=19350 TEST_RUNNER_SYNC_DELAY=1.0 xcodebuild test ...
    ///     ffmpeg -i sync.flv -vf blackdetect=d=0.1 -af silencedetect=d=0.3 -f null -
    ///
    /// TEST_RUNNER_SYNC_AUDIO_FROM=4.27 simulates a microphone returning after the timeout.
    /// TEST_RUNNER_SYNC_BYPASS=1 sends the way the app did before, to compare with.
    func testAgainstAnRTMPServer() async throws {
        let environment = ProcessInfo.processInfo.environment
        guard let port = environment["SYNC_RTMP_PORT"] else { throw XCTSkip("Needs SYNC_RTMP_PORT") }
        let delay = Double(environment["SYNC_DELAY"] ?? "") ?? 1
        let audioFrom = Double(environment["SYNC_AUDIO_FROM"] ?? "") ?? 0
        let bypass = environment["SYNC_BYPASS"] != nil

        let mixer = MediaMixer(captureSessionMode: .manual)
        await mixer.startRunning()
        let graphic = environment["GRAF_RTMP"] == nil ? nil : CameraGraphicCapture()
        let feeder = Task.detached { try await Self.feed(mixer, videoDelay: delay, audioFrom: audioFrom, graphic: graphic) }
        // The camera and the microphone are running before the broadcast starts.
        try await Task.sleep(for: .seconds(delay + 0.5))

        let connection = RTMPConnection(fourCcList: nil, videoFourCcInfoMap: nil, audioFourCcInfoMap: nil, capsEx: 0)
        let stream = RTMPStream(connection: connection)
        try await stream.setVideoSettings(StreamQuality.low.videoCodecSettings)
        try await stream.setAudioSettings(StreamQuality.low.audioCodecSettings)
        let output = SyncedStreamOutput(stream: stream, graphicCapture: graphic, bitrate: 1_000_000)
        if bypass { await mixer.addOutput(stream) } else { await mixer.addOutput(output) }
        _ = try await connection.connect("rtmp://127.0.0.1:\(port)/live")
        if !bypass { await output.prime() }
        _ = try await stream.publish("sync")
        output.publishingStarted()

        try await feeder.value
        _ = try? await stream.close()
        try? await connection.close()
        output.finish()
        await mixer.stopRunning()
    }

    private static func feed(_ mixer: MediaMixer, videoDelay: Double, audioFrom: Double, graphic: CameraGraphicCapture?) async throws {
        let format = AVAudioFormat(standardFormatWithSampleRate: 48_000, channels: 1)!
        let origin = CMClockGetTime(CMClockGetHostTimeClock()).seconds
        func now() -> Double { CMClockGetTime(CMClockGetHostTimeClock()).seconds - origin }
        func isSignal(_ time: Double) -> Bool { (5.0..<5.5).contains(time) }
        let black = makeFrame(luma: 16), white = makeFrame(luma: 235)

        var frame = 0, block = 0
        var receiver = CameraPiReceiver()
        receiver.select(deviceID: "pi")
        receiver.use(.wifi)
        let authority = CameraGraphicAuthority(matchId: "match", cameraId: "camera", piId: "pi", timebaseId: "boot", originSampleTimeMs: 0, controlling: true, timeMappingAvailable: true)
        var sampleID = 0
        var lastUpdate = 0.0
        while now() < 12 {
            let host = CMClockGetTime(CMClockGetHostTimeClock()).seconds
            if let graphic, host - lastUpdate >= 0.2 {
                sampleID += 1
                let ms = Int64((host - origin + 10) * 1000)
                let json = """
                {"version":1,"nonce":"n","deviceId":"pi","timebaseId":"boot","sampleId":\(sampleID),"sampleTimeMs":\(ms),"replyTimeMs":\(ms),"home":{"value":0,"sinceMs":0},"away":{"value":8,"sinceMs":0},"period":{"value":2,"sinceMs":0},"clock":{"hundredths":5950,"direction":0,"step":1,"sinceMs":0}}
                """
                let sample = try JSONDecoder().decode(CameraPiSample.self, from: Data(json.utf8))
                _ = receiver.receive(.init(sample: sample, sent: host - 0.002, received: host), via: .wifi)
                graphic.update(CameraGraphicTiming(authority: authority, receiver: receiver, now: host))
                lastUpdate = host
            }
            while (Double(block) + 1) * 1024 / 48_000 <= now() {
                let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 1024)!
                buffer.frameLength = 1024
                for i in 0..<1024 {
                    let time = Double(block * 1024 + i) / 48_000
                    buffer.floatChannelData![0][i] = isSignal(time) ? Float(sin(2 * .pi * 1000 * time)) * 0.5 : 0
                }
                let when = AVAudioTime(
                    hostTime: AVAudioTime.hostTime(forSeconds: origin + Double(block) * 1024 / 48_000),
                    sampleTime: AVAudioFramePosition(block * 1024),
                    atRate: 48_000
                )
                if Double(block * 1024) / 48_000 >= audioFrom { await mixer.append(buffer, when: when) }
                block += 1
            }
            while Double(frame) / 30 + videoDelay <= now() {
                let time = Double(frame) / 30
                var timing = CMSampleTimingInfo(
                    duration: CMTime(value: 1, timescale: 30),
                    presentationTimeStamp: CMTime(seconds: origin + time, preferredTimescale: 1_000_000),
                    decodeTimeStamp: .invalid
                )
                let pixels = isSignal(time) ? white : black
                var description: CMVideoFormatDescription?
                CMVideoFormatDescriptionCreateForImageBuffer(allocator: nil, imageBuffer: pixels, formatDescriptionOut: &description)
                var sample: CMSampleBuffer?
                CMSampleBufferCreateReadyWithImageBuffer(
                    allocator: nil, imageBuffer: pixels, formatDescription: description!,
                    sampleTiming: &timing, sampleBufferOut: &sample
                )
                await mixer.append(sample!)
                frame += 1
            }
            try await Task.sleep(for: .milliseconds(5))
        }
    }

    private static func makeFrame(luma: UInt8) -> CVPixelBuffer {
        var pixels: CVPixelBuffer?
        CVPixelBufferCreate(
            nil, 1280, 720, kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
            [kCVPixelBufferIOSurfacePropertiesKey: [:]] as CFDictionary, &pixels
        )
        let buffer = pixels!
        CVPixelBufferLockBaseAddress(buffer, [])
        for (plane, value) in [(0, luma), (1, 128)] {
            memset(
                CVPixelBufferGetBaseAddressOfPlane(buffer, plane), Int32(value),
                CVPixelBufferGetBytesPerRowOfPlane(buffer, plane) * CVPixelBufferGetHeightOfPlane(buffer, plane)
            )
        }
        CVPixelBufferUnlockBaseAddress(buffer, [])
        return buffer
    }
}
