import AVFoundation
import UniformTypeIdentifiers
import XCTest
@testable import CourtsideCamera

/// Joins real pieces, made the way the recorder makes them: fragmented MP4 with
/// H.264 and AAC, a key frame at every seam.
final class RecordingCopyTests: XCTestCase {
    override func setUp() { RecordingCopy.clean() }

    func testJoinsPartsAndLeavesOutAPieceThatIsGone() async throws {
        let folder = temporaryFolder()
        var parts: [RecordingManifest.Part] = []
        for n in 1...2 { parts.append(try await PieceMaker.part(n, seconds: 6, size: n == 1 ? (320, 180) : (640, 360), in: folder)) }
        XCTAssertGreaterThanOrEqual(parts[0].pieces.count, 3)
        let manifest = self.manifest(parts)

        let film = try await RecordingCopy.make(manifest, from: folder, free: nil) { _ in }
        XCTAssertEqual(film.lastPathComponent, "Hemmalaget – Gäst-erna 2026-12-14.mp4")
        let asset = AVURLAsset(url: film)
        let duration = try await asset.load(.duration).seconds
        XCTAssertEqual(duration, 12, accuracy: 0.2)
        let (pictures, sounds) = try await times(asset)
        XCTAssertEqual(pictures.count, 360, accuracy: 2)
        XCTAssertEqual(pictures, pictures.sorted())
        let longest = zip(pictures, pictures.dropFirst()).map { $1 - $0 }.max()!
        XCTAssertLessThan(longest, 0.1, "no hole at a seam")
        XCTAssertEqual(try XCTUnwrap(sounds.last), try XCTUnwrap(pictures.last), accuracy: 0.15)

        // The first part has the same times as when its pieces are read as one file.
        var whole = try Data(contentsOf: folder.appendingPathComponent("p1/init.mp4"))
        for piece in parts[0].pieces {
            whole += try Data(contentsOf: folder.appendingPathComponent(RecordingManifest.pieceFile(part: 1, piece: piece.n)))
        }
        let one = folder.appendingPathComponent("whole.mp4")
        try whole.write(to: one)
        let expected = try await times(AVURLAsset(url: one))
        for (got, want) in [(pictures, expected.pictures), (sounds, expected.sounds)] {
            // The encoder's first two blocks hold no sound, and are left out of a film.
            let want = want.drop { $0 < got[0] - 0.002 }
            XCTAssertGreaterThan(want.count, 150)
            let worst = zip(got, want).map { abs($0 - $1) }.max()!
            XCTAssertLessThan(worst, 0.002)
        }

        // It can be decoded all the way, also where the size of the picture changes.
        let reader = try AVAssetReader(asset: asset)
        let output = AVAssetReaderTrackOutput(
            track: try await asset.loadTracks(withMediaType: .video)[0],
            outputSettings: [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA]
        )
        reader.add(output)
        reader.startReading()
        var decoded = 0
        while let sample = output.copyNextSampleBuffer() { if CMSampleBufferGetImageBuffer(sample) != nil { decoded += 1 } }
        XCTAssertEqual(reader.status, .completed)
        XCTAssertEqual(decoded, 360, accuracy: 1)

        // Without the second piece the film is that much shorter, not frozen.
        var holed = parts
        let gone = holed[0].pieces.remove(at: 1)
        let shorter = try await RecordingCopy.make(self.manifest(holed), from: folder, free: nil) { _ in }
        let length = try await AVURLAsset(url: shorter).load(.duration).seconds
        XCTAssertEqual(length, 12 - gone.duration, accuracy: 0.2)

        let left = try FileManager.default.contentsOfDirectory(atPath: RecordingCopy.folder.path)
        XCTAssertEqual(left, [film.lastPathComponent], "no temporary files are left")
        RecordingCopy.clean()
        XCTAssertFalse(FileManager.default.fileExists(atPath: RecordingCopy.folder.path))
    }

    @MainActor
    func testExportHoldsPiecesUntilDeliveryAndChecksCurrentPermission() async throws {
        let store = RecordingStore(root: temporaryFolder())
        let id = "x"
        let part = try await PieceMaker.part(1, seconds: 6, in: store.folder(id))
        try store.add(StoredRecording(manifest: manifest([part]), apiUrl: "club", isFinished: true))
        var allowed = true
        var delivered = false
        func copy() async throws {
            try await store.exportCopy(id, allowed: {
                $0.permitsExport(apiUrl: "club", clubAllows: allowed)
            }, free: nil, progress: { _ in }) { url in
                delivered = true
                XCTAssertTrue(store.hasPieces(id))
                let length = try await AVURLAsset(url: url).load(.duration).seconds
                XCTAssertEqual(length, 6, accuracy: 0.2)
            }
        }
        let revoked = Task { @MainActor in allowed = false }
        do { try await copy(); XCTFail("revoked") } catch RecordingCopy.Failure.unavailable {}
        await revoked.value
        XCTAssertFalse(delivered)
        XCTAssertFalse(FileManager.default.fileExists(atPath: RecordingCopy.folder.appendingPathComponent(RecordingCopy.fileName(manifest([part]))).path))
        allowed = true
        let cleanup = Task { @MainActor in store.deleteFiles(id, everything: true) }
        try await copy()
        await cleanup.value
        XCTAssertTrue(delivered)
        XCTAssertFalse(store.hasPieces(id))
        XCTAssertNil(store[id]?.upload?.deleting)
    }

    @MainActor
    func testOldSheetCannotExportADeletedMatch() async throws {
        let store = RecordingStore(root: temporaryFolder())
        let id = try TestRecording.make(in: store, apiUrl: "club")
        let stale = try XCTUnwrap(store[id])
        store.update(id) { $0.status = .init(recordingId: id, state: .deleted, need: "none", missing: [], streamId: nil,
                                           receivedBytes: 0, totalBytes: 0, error: nil) }
        XCTAssertTrue(stale.mayBeCopied(apiUrl: "club", clubAllows: true))
        do {
            try await store.exportCopy(id, allowed: { $0.permitsExport(apiUrl: "club", clubAllows: true) },
                                       free: nil, progress: { _ in }) { _ in XCTFail("delivered") }
            XCTFail("deleted")
        } catch RecordingCopy.Failure.unavailable {}
    }

    func testSaysWhenThereIsNoRoom() async throws {
        let folder = temporaryFolder()
        let part = try await PieceMaker.part(1, seconds: 2, in: folder)
        do {
            _ = try await RecordingCopy.make(manifest([part]), from: folder, free: 1000) { _ in }
            XCTFail()
        } catch RecordingCopy.Failure.noRoom {}
        XCTAssertFalse(FileManager.default.fileExists(atPath: RecordingCopy.folder.path))
    }

    private func manifest(_ parts: [RecordingManifest.Part]) -> RecordingManifest {
        RecordingManifest(
            recordingId: "x", mode: .live, streamIds: [], cameraName: "L", team: "Hemmalaget", opponent: "Gäst/erna",
            matchDate: "2026-12-14", startedAt: Date(), parts: parts, events: []
        )
    }

    private func times(_ asset: AVAsset) async throws -> (pictures: [Double], sounds: [Double]) {
        var result: [[Double]] = []
        for type in [AVMediaType.video, .audio] {
            let track = try await asset.loadTracks(withMediaType: type)[0]
            let reader = try AVAssetReader(asset: asset)
            let output = AVAssetReaderTrackOutput(track: track, outputSettings: nil)
            reader.add(output)
            reader.startReading()
            var times: [Double] = []
            while let sample = output.copyNextSampleBuffer() {
                let count = CMSampleBufferGetNumSamples(sample)
                let start = CMSampleBufferGetPresentationTimeStamp(sample).seconds
                let length = CMSampleBufferGetDuration(sample).seconds
                for i in 0..<count { times.append(start + length * Double(i) / Double(count)) }
            }
            result.append(times)
        }
        return (result[0], result[1])
    }
}

/// Makes one part of a recording, in pieces of two seconds.
enum PieceMaker {
    private final class Collector: NSObject, AVAssetWriterDelegate {
        let folder: URL
        let part: Int
        var initBytes = 0
        var pieces: [RecordingManifest.Piece] = []

        init(folder: URL, part: Int) {
            self.folder = folder
            self.part = part
        }

        func assetWriter(
            _ writer: AVAssetWriter, didOutputSegmentData data: Data, segmentType: AVAssetSegmentType,
            segmentReport: AVAssetSegmentReport?
        ) {
            if segmentType == .initialization {
                initBytes = data.count
                try? data.write(to: folder.appendingPathComponent(RecordingManifest.initFile(part: part)))
            } else {
                let n = pieces.count + 1
                let video = segmentReport?.trackReports.first { $0.mediaType == .video }
                let start = pieces.last.map { $0.start + $0.duration } ?? 0
                pieces.append(.init(n: n, start: start, duration: video?.duration.seconds ?? 0, bytes: data.count))
                try? data.write(to: folder.appendingPathComponent(RecordingManifest.pieceFile(part: part, piece: n)))
            }
        }
    }

    static func part(_ n: Int, seconds: Int, size: (Int, Int) = (320, 180), in folder: URL) async throws -> RecordingManifest.Part {
        try FileManager.default.createDirectory(at: folder.appendingPathComponent("p\(n)"), withIntermediateDirectories: true)
        let collector = Collector(folder: folder, part: n)
        let writer = AVAssetWriter(contentType: UTType(AVFileType.mp4.rawValue)!)
        writer.outputFileTypeProfile = .mpeg4AppleHLS
        writer.preferredOutputSegmentInterval = CMTime(seconds: 2, preferredTimescale: 600)
        writer.initialSegmentStartTime = .zero
        writer.delegate = collector
        let video = AVAssetWriterInput(mediaType: .video, outputSettings: [
            AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: size.0, AVVideoHeightKey: size.1,
            AVVideoCompressionPropertiesKey: [
                AVVideoMaxKeyFrameIntervalDurationKey: 2, AVVideoAllowFrameReorderingKey: false,
            ],
        ])
        let audio = AVAssetWriterInput(mediaType: .audio, outputSettings: [
            AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 48_000, AVNumberOfChannelsKey: 1, AVEncoderBitRateKey: 64_000,
        ])
        let pixels = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: video, sourcePixelBufferAttributes: [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
            kCVPixelBufferWidthKey as String: size.0, kCVPixelBufferHeightKey as String: size.1,
        ])
        writer.add(video)
        writer.add(audio)
        guard writer.startWriting() else { throw writer.error! }
        writer.startSession(atSourceTime: .zero)

        var format: CMAudioFormatDescription?
        var description = AudioStreamBasicDescription(
            mSampleRate: 48_000, mFormatID: kAudioFormatLinearPCM,
            mFormatFlags: kAudioFormatFlagIsSignedInteger | kAudioFormatFlagIsPacked,
            mBytesPerPacket: 2, mFramesPerPacket: 1, mBytesPerFrame: 2, mChannelsPerFrame: 1, mBitsPerChannel: 16, mReserved: 0
        )
        CMAudioFormatDescriptionCreate(
            allocator: nil, asbd: &description, layoutSize: 0, layout: nil, magicCookieSize: 0, magicCookie: nil,
            extensions: nil, formatDescriptionOut: &format
        )
        for frame in 0..<(seconds * 30) {
            while !video.isReadyForMoreMediaData || !audio.isReadyForMoreMediaData { try await Task.sleep(for: .milliseconds(2)) }
            var buffer: CVPixelBuffer?
            CVPixelBufferPoolCreatePixelBuffer(nil, pixels.pixelBufferPool!, &buffer)
            CVPixelBufferLockBaseAddress(buffer!, [])
            memset(CVPixelBufferGetBaseAddress(buffer!), Int32(frame % 255), CVPixelBufferGetDataSize(buffer!))
            CVPixelBufferUnlockBaseAddress(buffer!, [])
            pixels.append(buffer!, withPresentationTime: CMTime(value: CMTimeValue(frame), timescale: 30))

            var block: CMBlockBuffer?
            CMBlockBufferCreateWithMemoryBlock(
                allocator: nil, memoryBlock: nil, blockLength: 3200, blockAllocator: nil, customBlockSource: nil,
                offsetToData: 0, dataLength: 3200, flags: kCMBlockBufferAssureMemoryNowFlag, blockBufferOut: &block
            )
            CMBlockBufferFillDataBytes(with: 0, blockBuffer: block!, offsetIntoDestination: 0, dataLength: 3200)
            var sample: CMSampleBuffer?
            CMAudioSampleBufferCreateReadyWithPacketDescriptions(
                allocator: nil, dataBuffer: block!, formatDescription: format!, sampleCount: 1600,
                presentationTimeStamp: CMTime(value: CMTimeValue(frame * 1600), timescale: 48_000),
                packetDescriptions: nil, sampleBufferOut: &sample
            )
            audio.append(sample!)
        }
        video.markAsFinished()
        audio.markAsFinished()
        await writer.finishWriting()
        if let error = writer.error { throw error }
        return .init(
            n: n, startedAt: Date(), quality: "high", bitrate: 5_000_000, initBytes: collector.initBytes,
            pieces: collector.pieces, ended: .pause
        )
    }
}
