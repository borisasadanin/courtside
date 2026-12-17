import AVFoundation
import HaishinKit
import XCTest
@testable import CourtsideCamera

/// Records a synthetic camera through a real mixer, encoder and file writer, and
/// decodes the pieces again.
///
/// To look at the pieces with ffprobe, or to record for longer:
///
///     TEST_RUNNER_RECORDER_OUT=/tmp/out TEST_RUNNER_RECORDER_SECONDS=240 xcodebuild test ...
final class LocalRecorderTests: XCTestCase {
    private final class Log: @unchecked Sendable {
        struct Part { var startedAt = Date(); var quality = StreamQuality.low; var pieces: [RecordingManifest.Piece] = []; var ended: RecordingManifest.Part.End? }
        private let lock = NSLock()
        private var _parts: [Int: Part] = [:]
        var parts: [Int: Part] { lock.withLock { _parts } }

        func add(_ event: LocalRecorder.Event) {
            lock.withLock {
                switch event {
                case .opened(let n, let at, let quality): _parts[n] = Part(startedAt: at, quality: quality)
                case .initialized: break
                case .piece(let n, let piece): _parts[n]?.pieces.append(piece)
                case .closed(let n, let end): _parts[n]?.ended = end
                case .failed(_, let error): XCTFail("\(error)")
                }
            }
        }
    }

    private var folder: URL!
    private var log: Log!
    private var mixer: MediaMixer!
    private var recorder: LocalRecorder!

    override func setUp() async throws {
        let name = name.components(separatedBy: CharacterSet.alphanumerics.inverted).joined()
        let root = ProcessInfo.processInfo.environment["RECORDER_OUT"].map { URL(fileURLWithPath: $0) }
            ?? FileManager.default.temporaryDirectory
        folder = root.appendingPathComponent(name)
        try? FileManager.default.removeItem(at: folder)
        log = Log()
        mixer = MediaMixer(captureSessionMode: .manual)
        recorder = LocalRecorder(folder: folder) { [log] in log!.add($0) }
        await mixer.addOutput(recorder)
        await mixer.startRunning()
    }

    override func tearDown() async throws {
        await mixer.stopRunning()
        if ProcessInfo.processInfo.environment["RECORDER_OUT"] == nil { try? FileManager.default.removeItem(at: folder) }
    }

    private func measure(_ part: Int, frequency: Bool = false) async throws -> Measurement {
        let pieces = try XCTUnwrap(log.parts[part]).pieces
        return try await Measurement(files: [folder.appendingPathComponent(RecordingManifest.initFile(part: part))]
            + pieces.map { folder.appendingPathComponent(RecordingManifest.pieceFile(part: part, piece: $0.n)) }, measureFrequency: frequency)
    }

    private func checkSync(_ measurement: Measurement, flashes: Int, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertEqual(measurement.flashes.count, flashes, file: file, line: line)
        XCTAssertEqual(measurement.tones.count, measurement.flashes.count, file: file, line: line)
        print("tone after flash, ms:", zip(measurement.tones, measurement.flashes).map { Int(($0 - $1) * 1000) })
        for (flash, tone) in zip(measurement.flashes, measurement.tones) {
            XCTAssertEqual(flash, tone, accuracy: 2.0 / 30, "flash and tone", file: file, line: line)
        }
    }

    /// The pieces follow each other, have the files they say, and no frame or sound is missing.
    private func checkWhole(_ n: Int, _ measurement: Measurement, file: StaticString = #filePath, line: UInt = #line) throws {
        let pieces = try XCTUnwrap(log.parts[n]).pieces
        XCTAssertEqual(pieces.map(\.n), Array(1...pieces.count), file: file, line: line)
        let start = try Data(contentsOf: folder.appendingPathComponent(RecordingManifest.initFile(part: n)))
        let track = try XCTUnwrap(VideoTrackInfo(initSegment: start), file: file, line: line)
        var end = PartWriter.leadIn
        for piece in pieces {
            XCTAssertEqual(piece.start, end, accuracy: 0.002, file: file, line: line)
            end = piece.start + piece.duration
            let url = folder.appendingPathComponent(RecordingManifest.pieceFile(part: n, piece: piece.n))
            let data = try Data(contentsOf: url)
            XCTAssertEqual(data.count, piece.bytes, file: file, line: line)
            // The file says the same as the manifest.
            let read = try XCTUnwrap(track.span(of: data), file: file, line: line)
            XCTAssertEqual(read.start, piece.start, accuracy: 0.002, file: file, line: line)
            XCTAssertEqual(read.duration, piece.duration, accuracy: 0.002, file: file, line: line)
        }
        for piece in pieces.dropLast() {
            XCTAssertEqual(piece.duration, PartWriter.pieceSeconds, accuracy: 0.1, file: file, line: line)
        }
        // Apple's reader leaves out the lead-in and counts from the first frame.
        XCTAssertEqual(measurement.videoEnd + PartWriter.leadIn, end, accuracy: 0.05, file: file, line: line)
        XCTAssertEqual(measurement.audioStart, 0, accuracy: 0.03, file: file, line: line)
        XCTAssertEqual(measurement.audioEnd, measurement.videoEnd, accuracy: 0.05, file: file, line: line)
    }

    /// The picture is 1.2 s late, as with the strongest stabilization.
    func testPiecesAreWholeAndInSync() async throws {
        let seconds = Double(ProcessInfo.processInfo.environment["RECORDER_SECONDS"] ?? "") ?? 24
        let camera = SyntheticCamera(mixer: mixer, videoDelay: 1.2)
        await camera.run()
        try await Task.sleep(for: .seconds(0.5))
        recorder.record(.high)
        try await Task.sleep(for: .seconds(seconds))
        let pressed = LocalRecorder.now
        recorder.close(.stop, at: pressed)
        await recorder.settle()
        await camera.stop()

        let part = try XCTUnwrap(log.parts[1])
        XCTAssertEqual(log.parts.count, 1)
        XCTAssertEqual(part.ended, .stop)
        let measurement = try await measure(1)
        // The picture from the moment of the press was still on its way.
        XCTAssertEqual(measurement.videoEnd, seconds, accuracy: 0.2)
        try checkWhole(1, measurement)
        checkSync(measurement, flashes: Int((seconds + 0.5 + 2.5) / 5))
        XCTAssertLessThan(measurement.longestStep, 0.05)
        XCTAssertEqual(measurement.silences, [])
        XCTAssertEqual(recorder.position(at: pressed - 3)?.part, 1)
        XCTAssertEqual(try XCTUnwrap(recorder.position(at: pressed - 3)).offset, measurement.videoEnd - 3, accuracy: 0.05)
        XCTAssertNil(recorder.position(at: pressed + 1))
    }

    /// Stabilization switched on and off in the middle: the delay jumps, the sync stays.
    func testStaysInSyncWhenThePictureDelayChanges() async throws {
        let camera = SyntheticCamera(mixer: mixer, videoDelay: 0.05)
        await camera.run()
        recorder.record(.low)
        try await Task.sleep(for: .seconds(8.5))
        await camera.setVideoDelay(1.5)
        try await Task.sleep(for: .seconds(9))
        await camera.setVideoDelay(0.05)
        try await Task.sleep(for: .seconds(5.5))
        recorder.close(.stop)
        await recorder.settle()
        await camera.stop()

        let measurement = try await measure(1)
        XCTAssertEqual(log.parts.count, 1)
        try checkWhole(1, measurement)
        checkSync(measurement, flashes: 5)
        XCTAssertEqual(measurement.silences, [])
    }

    /// A pause ends the part; a new quality goes on from the very next frame.
    func testPartsForPauseAndQuality() async throws {
        let camera = SyntheticCamera(mixer: mixer, videoDelay: 0.6)
        await camera.run()
        recorder.record(.low)
        try await Task.sleep(for: .seconds(4))
        recorder.close(.pause)
        try await Task.sleep(for: .seconds(3))
        let resumed = LocalRecorder.now
        recorder.record(.low)
        try await Task.sleep(for: .seconds(4))
        recorder.record(.high)
        try await Task.sleep(for: .seconds(4))
        recorder.close(.away, now: true)
        await recorder.settle()
        let away = LocalRecorder.now
        try await Task.sleep(for: .seconds(0.5))
        await camera.stop()

        let parts = log.parts
        XCTAssertEqual(parts.count, 3)
        XCTAssertEqual(parts[1]?.ended, .pause)
        XCTAssertEqual(parts[2]?.ended, .quality)
        XCTAssertEqual(parts[3]?.ended, .away)
        XCTAssertEqual(parts[3]?.quality, .high)
        for n in 1...3 {
            let measurement = try await measure(n)
            try checkWhole(n, measurement)
            XCTAssertEqual(measurement.silences, [], "part \(n)")
        }
        // Filming went on at the press, though its picture came 0.6 s later.
        let offset = try XCTUnwrap(recorder.position(at: resumed + 1)).offset
        XCTAssertEqual(offset, 1, accuracy: 0.05)
        let second = try XCTUnwrap(parts[2]), third = try XCTUnwrap(parts[3])
        let length = try XCTUnwrap(second.pieces.last.map { $0.start + $0.duration })
        XCTAssertEqual(third.startedAt.timeIntervalSince(second.startedAt), length - PartWriter.leadIn, accuracy: 0.01)
        XCTAssertNil(recorder.position(at: away))
    }

    /// A phone call takes the microphone. The picture goes on, with silence, and
    /// the sound is back in its right place afterwards.
    func testSilenceWhileTheMicrophoneIsAway() async throws {
        let camera = SyntheticCamera(mixer: mixer, videoDelay: 0.05)
        await camera.run()
        recorder.record(.low)
        try await Task.sleep(for: .seconds(4))
        await camera.setSound(false)
        try await Task.sleep(for: .seconds(6))
        await camera.setSound(true)
        try await Task.sleep(for: .seconds(8))
        recorder.close(.stop)
        await recorder.settle()
        await camera.stop()

        let measurement = try await measure(1)
        try checkWhole(1, measurement)
        XCTAssertLessThan(measurement.longestStep, 0.05)
        XCTAssertEqual(measurement.silences.count, 1)
        // Flashes at 2, 7 (no sound), 12 and 17 s.
        XCTAssertEqual(measurement.flashes.count, 4)
        XCTAssertEqual(measurement.tones.count, 3)
        XCTAssertEqual(try XCTUnwrap(measurement.flashes.last), try XCTUnwrap(measurement.tones.last), accuracy: 2.0 / 30)
    }

    func testLateStereoMicrophone() async throws { try await checkLateAudio(rate: 48_000, channels: 2) }
    func testLate44100Microphone() async throws { try await checkLateAudio(rate: 44_100, channels: 1) }
    func testLateMonoMicrophone() async throws { try await checkLateAudio(rate: 48_000, channels: 1) }

    private func checkLateAudio(rate: Double, channels: Int) async throws {
        let camera = SyntheticCamera(mixer: mixer, videoDelay: 0.1, width: 640, height: 360)
        await camera.setSound(false)
        await camera.run()
        recorder.record(.low)
        try await Task.sleep(for: .seconds(3.5))
        XCTAssertNotNil(log.parts[1], "the writer should already have opened without a microphone")
        try await BroadcastRecoveryTests.tone(mixer, seconds: 2.5, rate: rate, channels: channels)
        recorder.close(.stop)
        await recorder.settle()
        await camera.stop()
        let measurement = try await measure(1, frequency: true)
        try checkWhole(1, measurement)
        print("Late mic", rate, channels, "Hz", measurement.measuredHz ?? 0, "measured seconds", measurement.measuredSeconds)
        XCTAssertGreaterThan(measurement.measuredSeconds, 2)
        XCTAssertEqual(try XCTUnwrap(measurement.measuredHz), 1_000, accuracy: 12)
    }

    func testRecordsWithoutAMicrophone() async throws {
        let camera = SyntheticCamera(mixer: mixer, videoDelay: 0.05)
        await camera.setSound(false)
        await camera.run()
        recorder.record(.low)
        try await Task.sleep(for: .seconds(5))
        recorder.close(.stop)
        await recorder.settle()
        await camera.stop()
        let measurement = try await measure(1)
        XCTAssertEqual(measurement.videoEnd, 3, accuracy: 0.3)
        XCTAssertEqual(measurement.audioEnd, measurement.videoEnd, accuracy: 0.05)
    }
}
