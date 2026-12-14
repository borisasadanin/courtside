import AVFoundation

/// Writes one part of a recording: a fragmented MP4 cut into pieces of about ten
/// seconds, each in a file of its own. Lives on the recorder's queue.
///
/// Time 0 of the part is `leadIn` before its first frame.
final class PartWriter: NSObject, AVAssetWriterDelegate, @unchecked Sendable {
    enum Output {
        case initialized(bytes: Int)
        case piece(RecordingManifest.Piece)
        case failed(Error)
    }

    static let pieceSeconds: Double = 10
    static let keyFrameSeconds: Double = 2

    /// AAC begins with two blocks of nothing. The writer makes room for them by
    /// moving everything this much later, picture and sound alike.
    static let leadIn: Double = 2080 / 48_000

    let n: Int
    let quality: StreamQuality
    /// The capture time of the first frame.
    let startTime: Double
    /// The capture time of the newest frame.
    private(set) var lastFrame: Double
    /// How far the sound has been written, in capture time.
    private(set) var soundEnd: Double
    /// Set once no more frames are wanted: where the part ends.
    var endTime: Double?
    private(set) var droppedFrames = 0

    private let folder: URL
    private let output: @Sendable (Output) -> Void
    private let writer: AVAssetWriter
    private let video: AVAssetWriterInput
    private let pixels: AVAssetWriterInputPixelBufferAdaptor
    private let audio: AVAssetWriterInput
    private let audioFormat: CMFormatDescription
    private let rate: Double
    private let channels: Int
    private var writtenSamples = 0
    private var pieceCount = 0
    private var pieceEnd: Double = 0
    /// A file could not be written. What comes after would leave a hole.
    private var isBroken = false

    var isWriting: Bool { writer.status == .writing }
    var error: Error? { writer.error }

    init(
        n: Int, quality: StreamQuality, frameSize: CGSize, startTime: Double, sound: SoundTrack,
        folder: URL, output: @escaping @Sendable (Output) -> Void
    ) throws {
        self.n = n
        self.quality = quality
        self.startTime = startTime
        lastFrame = startTime
        soundEnd = startTime
        self.folder = folder
        self.output = output
        rate = sound.rate
        channels = sound.channels

        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)

        writer = AVAssetWriter(contentType: .mpeg4Movie)
        writer.outputFileTypeProfile = .mpeg4AppleHLS
        writer.preferredOutputSegmentInterval = CMTime(seconds: Self.pieceSeconds, preferredTimescale: 1)
        writer.initialSegmentStartTime = .zero

        // Never larger than what the camera gives: a picture blown up takes
        // space and shows nothing more.
        var size = quality.videoSize
        if frameSize.width * frameSize.height < size.width * size.height { size = frameSize }
        video = AVAssetWriterInput(mediaType: .video, outputSettings: [
            AVVideoCodecKey: AVVideoCodecType.h264,
            AVVideoWidthKey: Int(size.width),
            AVVideoHeightKey: Int(size.height),
            AVVideoScalingModeKey: AVVideoScalingModeResizeAspectFill,
            AVVideoCompressionPropertiesKey: [
                AVVideoAverageBitRateKey: quality.videoBitRate,
                AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel,
                // The platform cuts without re-encoding, which B-frames would spoil.
                AVVideoAllowFrameReorderingKey: false,
                AVVideoMaxKeyFrameIntervalDurationKey: Self.keyFrameSeconds,
                AVVideoExpectedSourceFrameRateKey: 30,
            ] as [String: Any],
        ])
        video.expectsMediaDataInRealTime = true
        pixels = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: video)

        audio = AVAssetWriterInput(mediaType: .audio, outputSettings: [
            AVFormatIDKey: kAudioFormatMPEG4AAC,
            AVSampleRateKey: rate,
            AVNumberOfChannelsKey: channels,
            AVEncoderBitRateKey: quality.audioBitRate,
        ])
        audio.expectsMediaDataInRealTime = true
        var description = AudioStreamBasicDescription(
            mSampleRate: rate, mFormatID: kAudioFormatLinearPCM,
            mFormatFlags: kAudioFormatFlagIsSignedInteger | kAudioFormatFlagIsPacked,
            mBytesPerPacket: UInt32(channels * 2), mFramesPerPacket: 1, mBytesPerFrame: UInt32(channels * 2),
            mChannelsPerFrame: UInt32(channels), mBitsPerChannel: 16, mReserved: 0
        )
        var format: CMAudioFormatDescription?
        CMAudioFormatDescriptionCreate(
            allocator: nil, asbd: &description, layoutSize: 0, layout: nil,
            magicCookieSize: 0, magicCookie: nil, extensions: nil, formatDescriptionOut: &format
        )
        guard let format, writer.canAdd(video), writer.canAdd(audio) else { throw CocoaError(.fileWriteUnknown) }
        audioFormat = format
        super.init()

        writer.add(video)
        writer.add(audio)
        writer.delegate = self
        guard writer.startWriting() else { throw writer.error ?? CocoaError(.fileWriteUnknown) }
        writer.startSession(atSourceTime: .zero)
    }

    func append(_ frame: CVPixelBuffer, time: Double) {
        guard isWriting else { return }
        lastFrame = time
        guard video.isReadyForMoreMediaData else {
            droppedFrames += 1
            return
        }
        pixels.append(frame, withPresentationTime: CMTime(seconds: time - startTime, preferredTimescale: 90_000))
    }

    /// Write the sound up to a moment in capture time.
    func writeSound(from track: SoundTrack, upTo time: Double) {
        // Exact sample positions, so rounding never adds up over a match.
        let target = Int(((time - startTime) * rate).rounded())
        guard target > writtenSamples, isWriting, audio.isReadyForMoreMediaData else { return }
        let from = startTime + Double(writtenSamples) / rate
        let to = startTime + Double(target) / rate
        let samples = track.samples(from: from, to: to)
        guard let buffer = makeBuffer(samples) else { return }
        if audio.append(buffer) {
            writtenSamples = target
            soundEnd = to
        }
    }

    /// Finish the file. Every piece has been reported when it returns.
    func finish() async {
        let end = endTime ?? lastFrame
        guard isWriting else { return }
        video.markAsFinished()
        audio.markAsFinished()
        writer.endSession(atSourceTime: CMTime(seconds: end - startTime, preferredTimescale: 90_000))
        await writer.finishWriting()
        if writer.status == .failed, let error = writer.error { output(.failed(error)) }
    }

    private func makeBuffer(_ samples: [Int16]) -> CMSampleBuffer? {
        let bytes = samples.count * 2
        var block: CMBlockBuffer?
        guard CMBlockBufferCreateWithMemoryBlock(
            allocator: nil, memoryBlock: nil, blockLength: bytes, blockAllocator: nil, customBlockSource: nil,
            offsetToData: 0, dataLength: bytes, flags: kCMBlockBufferAssureMemoryNowFlag, blockBufferOut: &block
        ) == noErr, let block else { return nil }
        let copied = samples.withUnsafeBytes {
            CMBlockBufferReplaceDataBytes(with: $0.baseAddress!, blockBuffer: block, offsetIntoDestination: 0, dataLength: bytes)
        }
        guard copied == noErr else { return nil }
        var buffer: CMSampleBuffer?
        CMAudioSampleBufferCreateReadyWithPacketDescriptions(
            allocator: nil, dataBuffer: block, formatDescription: audioFormat, sampleCount: samples.count / channels,
            presentationTimeStamp: CMTime(value: CMTimeValue(writtenSamples), timescale: CMTimeScale(rate)),
            packetDescriptions: nil, sampleBufferOut: &buffer
        )
        return buffer
    }

    // MARK: AVAssetWriterDelegate

    /// Called by the writer one at a time, in order. The file is on disk before
    /// anyone hears of it.
    func assetWriter(
        _ writer: AVAssetWriter, didOutputSegmentData data: Data,
        segmentType: AVAssetSegmentType, segmentReport: AVAssetSegmentReport?
    ) {
        guard !isBroken else { return }
        do {
            switch segmentType {
            case .initialization:
                try write(data, as: "init.mp4")
                output(.initialized(bytes: data.count))
            case .separable:
                let report = segmentReport?.trackReports.first { $0.mediaType == .video }
                // A part that ends where a piece ends leaves a few blocks of sound
                // over, reported as a picture of no length at 0. Kept, it would
                // make the whole part seem to have no length.
                if segmentReport != nil, !((report?.duration.seconds ?? 0) > 0) { return }
                let start = report?.earliestPresentationTimeStamp.seconds ?? pieceEnd
                let duration = report?.duration.seconds ?? Self.pieceSeconds
                pieceCount += 1
                try write(data, as: String(format: "%05d.m4s", pieceCount))
                pieceEnd = start + duration
                output(.piece(.init(n: pieceCount, start: start, duration: duration, bytes: data.count)))
            @unknown default:
                break
            }
        } catch {
            isBroken = true
            output(.failed(error))
        }
    }

    private func write(_ data: Data, as name: String) throws {
        try data.write(
            to: folder.appendingPathComponent(name),
            options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication]
        )
    }
}
