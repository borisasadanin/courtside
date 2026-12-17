import AVFoundation
import HaishinKit
@testable import CourtsideCamera

/// Feeds a mixer with picture and sound as a phone would, in real time, with the
/// picture late as it is with stabilization.
///
/// A quiet tone plays all the time. Every `period` seconds there is a white flash
/// and a loud tone for half a second, so that what is recorded can be measured.
actor SyntheticCamera {
    struct Moment: Equatable {
        static let period = 5.0
        static func isSignal(_ time: Double) -> Bool {
            let phase = time.truncatingRemainder(dividingBy: period)
            return time > 1 && (2.0..<2.5).contains(phase)
        }
    }

    let mixer: MediaMixer
    private(set) var videoDelay: Double
    private(set) var isPictureOn = true
    private(set) var isSoundOn = true
    private let origin = LocalRecorder.now
    private let width: Int
    private let height: Int
    private var task: Task<Void, Never>?

    init(mixer: MediaMixer, videoDelay: Double, width: Int = 1920, height: Int = 1080) {
        self.mixer = mixer
        self.videoDelay = videoDelay
        self.width = width
        self.height = height
    }

    /// Capture time, as the recorder sees it, of the feed's time 0.
    var start: Double { origin }
    func setVideoDelay(_ delay: Double) { videoDelay = delay }
    func setPicture(_ on: Bool) { isPictureOn = on }
    func setSound(_ on: Bool) { isSoundOn = on }

    func run() {
        task = Task { await feed() }
    }

    func stop() async {
        task?.cancel()
        await task?.value
    }

    private func feed() async {
        let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 48_000, channels: 1, interleaved: true)!
        var pool: CVPixelBufferPool?
        CVPixelBufferPoolCreate(nil, nil, [
            kCVPixelBufferWidthKey: width, kCVPixelBufferHeightKey: height,
            kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
            kCVPixelBufferIOSurfacePropertiesKey: [:] as CFDictionary,
        ] as CFDictionary, &pool)

        var frame = 0, block = 0
        while !Task.isCancelled {
            let now = LocalRecorder.now - origin
            while (Double(block) + 1) * 1024 / 48_000 <= now {
                if isSoundOn {
                    let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 1024)!
                    buffer.frameLength = 1024
                    for i in 0..<1024 {
                        let time = Double(block * 1024 + i) / 48_000
                        let quiet = sin(2 * .pi * 220 * time) * 0.05
                        let loud = Moment.isSignal(time) ? sin(2 * .pi * 1000 * time) * 0.5 : 0
                        buffer.int16ChannelData![0][i] = Int16((quiet + loud) * 32_000)
                    }
                    let when = AVAudioTime(
                        hostTime: AVAudioTime.hostTime(forSeconds: origin + Double(block) * 1024 / 48_000),
                        sampleTime: AVAudioFramePosition(block * 1024), atRate: 48_000
                    )
                    await mixer.append(buffer, when: when)
                }
                block += 1
            }
            while Double(frame) / 30 + videoDelay <= now {
                let time = Double(frame) / 30
                // A change of the delay skips what was on its way, as a camera does.
                if isPictureOn, now - time < videoDelay + 0.5, let sample = picture(at: time, frame: frame, pool: pool!) {
                    await mixer.append(sample)
                }
                frame += 1
            }
            try? await Task.sleep(for: .milliseconds(4))
        }
    }

    private func picture(at time: Double, frame: Int, pool: CVPixelBufferPool) -> CMSampleBuffer? {
        var pixels: CVPixelBuffer?
        CVPixelBufferPoolCreatePixelBuffer(nil, pool, &pixels)
        guard let pixels else { return nil }
        CVPixelBufferLockBaseAddress(pixels, [])
        let luma = CVPixelBufferGetBaseAddressOfPlane(pixels, 0)!
        let row = CVPixelBufferGetBytesPerRowOfPlane(pixels, 0)
        memset(luma, Moment.isSignal(time) ? 235 : 40, row * height)
        // A bar that moves, so that there is something to see and to encode.
        let x = (frame * 8) % (width - 64)
        for y in (height / 3)..<(height / 2) { memset(luma + y * row + x, 120, 64) }
        memset(CVPixelBufferGetBaseAddressOfPlane(pixels, 1)!, 128, CVPixelBufferGetBytesPerRowOfPlane(pixels, 1) * height / 2)
        CVPixelBufferUnlockBaseAddress(pixels, [])

        var description: CMVideoFormatDescription?
        CMVideoFormatDescriptionCreateForImageBuffer(allocator: nil, imageBuffer: pixels, formatDescriptionOut: &description)
        var timing = CMSampleTimingInfo(
            duration: CMTime(value: 1, timescale: 30),
            presentationTimeStamp: CMTime(seconds: origin + time, preferredTimescale: 1_000_000_000),
            decodeTimeStamp: .invalid
        )
        var sample: CMSampleBuffer?
        CMSampleBufferCreateReadyWithImageBuffer(
            allocator: nil, imageBuffer: pixels, formatDescription: description!, sampleTiming: &timing, sampleBufferOut: &sample
        )
        return sample
    }
}

/// What a recorded file contains, decoded.
struct Measurement {
    var frames: [Double] = []
    var flashes: [Double] = []
    var tones: [Double] = []
    var videoEnd: Double = 0
    var audioStart: Double = 0
    var audioEnd: Double = 0
    var measuredHz: Double?
    var measuredSeconds = 0.0
    /// Whether the quiet tone is missing somewhere, and where.
    var silences: [Double] = []

    /// `files`: an init segment and its pieces, in order.
    init(files: [URL], measureFrequency: Bool = false) async throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).mp4")
        var data = Data()
        for file in files { data.append(try Data(contentsOf: file)) }
        try data.write(to: url)
        defer { try? FileManager.default.removeItem(at: url) }

        let asset = AVURLAsset(url: url)
        let reader = try AVAssetReader(asset: asset)
        let video = AVAssetReaderTrackOutput(
            track: try await asset.loadTracks(withMediaType: .video)[0],
            outputSettings: [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange]
        )
        let audio = AVAssetReaderTrackOutput(
            track: try await asset.loadTracks(withMediaType: .audio)[0],
            outputSettings: [
                AVFormatIDKey: kAudioFormatLinearPCM, AVLinearPCMBitDepthKey: 16, AVLinearPCMIsFloatKey: false,
                AVLinearPCMIsNonInterleaved: false, AVLinearPCMIsBigEndianKey: false,
            ]
        )
        reader.add(video)
        reader.add(audio)
        reader.startReading()

        var wasBright = false
        while let sample = video.copyNextSampleBuffer() {
            guard let pixels = sample.imageBuffer else { continue }
            let time = sample.presentationTimeStamp.seconds
            frames.append(time)
            videoEnd = time + (sample.duration.isNumeric ? sample.duration.seconds : 1.0 / 30)
            CVPixelBufferLockBaseAddress(pixels, .readOnly)
            let luma = CVPixelBufferGetBaseAddressOfPlane(pixels, 0)!.load(fromByteOffset: 1000, as: UInt8.self)
            CVPixelBufferUnlockBaseAddress(pixels, .readOnly)
            if luma > 150, !wasBright { flashes.append(time) }
            wasBright = luma > 150
        }
        var wasLoud = false, wasSilent = false, isFirst = true
        var periods = 0, measuredSamples = 0
        while let sample = audio.copyNextSampleBuffer() {
            guard let block = sample.dataBuffer, let bytes = try? block.dataBytes() else { continue }
            let time = sample.presentationTimeStamp.seconds
            if isFirst { audioStart = time }
            isFirst = false
            let values = bytes.withUnsafeBytes { Array($0.bindMemory(to: Int16.self)) }
            audioEnd = time + Double(values.count) / 48_000
            if measureFrequency {
                // A decoded buffer may contain both the leading silence and
                // the tone. Measure complete cycles, excluding partial edges.
                var below = false
                var previous: Int?
                for (index, value) in values.enumerated() {
                    if value < -4000 { below = true }
                    guard below, value > 4000 else { continue }
                    if let previous {
                        measuredSamples += index - previous
                        periods += 1
                    }
                    previous = index
                    below = false
                }
            }
            // 5 ms at a time.
            for i in stride(from: 0, to: values.count - 239, by: 240) {
                let peak = values[i..<(i + 240)].map { abs(Int($0)) }.max() ?? 0
                let at = time + Double(i) / 48_000
                if peak > 8000, !wasLoud { tones.append(at) }
                wasLoud = peak > 8000
                if peak < 300, !wasSilent { silences.append(at) }
                wasSilent = peak < 300
            }
        }
        measuredSeconds = Double(measuredSamples) / 48_000
        if measuredSeconds > 0 { measuredHz = Double(periods) / measuredSeconds }
        // The encoder's own first and last blocks are not missing sound.
        silences.removeAll { $0 < audioStart + 0.1 || $0 > audioEnd - 0.1 }
        if reader.status == .failed { throw reader.error! }
    }

    var longestStep: Double { zip(frames.dropFirst(), frames).map(-).max() ?? 0 }
}
