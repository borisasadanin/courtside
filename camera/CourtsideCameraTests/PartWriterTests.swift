import AVFoundation
import XCTest
@testable import CourtsideCamera

final class PartWriterTests: XCTestCase {
    private final class Log: @unchecked Sendable {
        private let lock = NSLock()
        private var _pieces: [RecordingManifest.Piece] = []
        var pieces: [RecordingManifest.Piece] { lock.withLock { _pieces } }
        func add(_ output: PartWriter.Output) {
            if case .piece(let piece) = output { lock.withLock { _pieces.append(piece) } }
        }
    }

    /// Ended just where a piece ends, the sound that is left over makes a piece
    /// of its own without a picture. It is not one, and lasts no ten seconds.
    func testEndingWhereAPieceEnds() async throws {
        for frames in 299...302 {
            let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            defer { try? FileManager.default.removeItem(at: folder) }
            let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 48_000, channels: 1, interleaved: true)!
            let silence = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 1600)!
            silence.frameLength = 1600
            var sound = SoundTrack()
            sound.append(silence, time: 100)
            let log = Log()
            let writer = try PartWriter(
                n: 1, quality: .low, frameSize: CGSize(width: 320, height: 180), startTime: 100, sound: sound,
                folder: folder.appendingPathComponent("p1")
            ) { log.add($0) }
            var picture: CVPixelBuffer?
            CVPixelBufferCreate(nil, 320, 180, kCVPixelFormatType_32BGRA, [kCVPixelBufferIOSurfacePropertiesKey: [:]] as CFDictionary, &picture)
            for i in 0..<frames {
                let time = 100 + Double(i) / 30
                if i > 0 { sound.append(silence, time: time) }
                writer.append(try XCTUnwrap(picture), time: time)
                writer.writeSound(from: sound, upTo: time + 1.0 / 30)
                // The writer wants it at about the pace of a camera.
                try await Task.sleep(for: .milliseconds(5))
            }
            writer.endTime = 100 + Double(frames) / 30
            await writer.finish()

            XCTAssertEqual(writer.droppedFrames, 0)
            let last = try XCTUnwrap(log.pieces.last)
            XCTAssertEqual(last.start + last.duration, Double(frames) / 30 + PartWriter.leadIn, accuracy: 0.04, "\(frames) frames")
            let files = try FileManager.default.contentsOfDirectory(atPath: folder.appendingPathComponent("p1").path)
            XCTAssertEqual(files.filter { $0.hasSuffix(".m4s") }.count, log.pieces.count)
        }
    }
}
