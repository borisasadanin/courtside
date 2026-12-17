import AVFoundation

/// Keeps the microphone's sound until the picture from the same moment has
/// arrived, and hands it out without holes.
///
/// A stabilized picture arrives up to a second or more after the sound from the
/// same moment (see SyncedStart.swift), and how much later changes when
/// stabilization is turned on or off. Everything here is therefore placed by
/// capture time, never by when it arrived. Where the microphone gave nothing, as
/// during a phone call, the gap is filled with silence: a part always has sound
/// from its first frame to its last.
///
/// 16-bit samples, interleaved. Not thread safe: lives on the recorder's queue.
struct SoundTrack {
    struct Block {
        let time: Double
        let samples: [Int16]
    }

    /// How much is kept when no picture arrives.
    static let maxKept: Double = 10
    /// Smaller differences are rounding in the capture times, not missing sound.
    static let tolerance: Double = 0.01

    private(set) var rate: Double = 48_000
    private(set) var channels = 1
    private(set) var blocks: [Block] = []
    private var converter: AVAudioConverter?
    private var outputFormat: AVAudioFormat?

    /// When the newest sound ends.
    var end: Double? { blocks.last.map { $0.time + duration($0) } }
    var start: Double? { blocks.first?.time }

    private func duration(_ block: Block) -> Double { Double(block.samples.count / channels) / rate }

    /// The first sound or, if it is late, the first writer decides the
    /// format. Even silence already written has a sample rate and channels.
    mutating func lockFormat(_ format: AVAudioFormat? = nil) {
        guard outputFormat == nil else { return }
        if let format {
            let native = format.sampleRate
            // What AAC takes at every bitrate in use here.
            rate = native == 44_100 ? native : 48_000
            channels = Int(min(format.channelCount, 2))
        }
        outputFormat = AVAudioFormat(
            commonFormat: .pcmFormatInt16, sampleRate: rate, channels: AVAudioChannelCount(channels), interleaved: true
        )
    }

    mutating func append(_ buffer: AVAudioPCMBuffer, time: Double) {
        lockFormat(buffer.format)
        guard let samples = convert(buffer), !samples.isEmpty else { return }
        var time = time
        // Two blocks in a row are joined sample to sample.
        if let end, abs(time - end) < Self.tolerance { time = end }
        blocks.append(Block(time: time, samples: samples))
        if let end { drop(before: end - Self.maxKept) }
    }

    mutating func drop(before time: Double) {
        let count = blocks.prefix { $0.time + duration($0) <= time }.count
        if count > 0 { blocks.removeFirst(count) }
    }

    /// The samples between two moments, with silence where there is no sound.
    func samples(from: Double, to: Double) -> [Int16] {
        let wanted = Int(((to - from) * rate).rounded())
        guard wanted > 0 else { return [] }
        var result: [Int16] = []
        result.reserveCapacity(wanted * channels)
        for block in blocks {
            let frames = block.samples.count / channels
            let offset = Int(((block.time - from) * rate).rounded())
            let next = result.count / channels
            guard offset < wanted, offset + frames > next else { continue }
            if offset > next {
                result.append(contentsOf: repeatElement(0, count: (offset - next) * channels))
            }
            let skip = max(next - offset, 0)
            let take = min(frames - skip, wanted - max(offset, next))
            guard take > 0 else { continue }
            result.append(contentsOf: block.samples[(skip * channels)..<((skip + take) * channels)])
        }
        result.append(contentsOf: repeatElement(0, count: wanted * channels - result.count))
        return result
    }

    private mutating func convert(_ buffer: AVAudioPCMBuffer) -> [Int16]? {
        guard let outputFormat else { return nil }
        let format = buffer.format
        let frames = Int(buffer.frameLength)
        if format.sampleRate == rate, Int(format.channelCount) == channels, let data = buffer.int16ChannelData,
           format.isInterleaved || channels == 1 {
            return Array(UnsafeBufferPointer(start: data[0], count: frames * channels))
        }
        if converter?.inputFormat != format {
            converter = AVAudioConverter(from: format, to: outputFormat)
            converter?.primeMethod = .none
        }
        let capacity = AVAudioFrameCount(Double(frames) * rate / format.sampleRate) + 64
        guard let converter, let output = AVAudioPCMBuffer(pcmFormat: outputFormat, frameCapacity: capacity) else { return nil }
        var isUsed = false
        var error: NSError?
        converter.convert(to: output, error: &error) { _, status in
            status.pointee = isUsed ? .noDataNow : .haveData
            defer { isUsed = true }
            return isUsed ? nil : buffer
        }
        guard error == nil, let data = output.int16ChannelData else { return nil }
        return Array(UnsafeBufferPointer(start: data[0], count: Int(output.frameLength) * channels))
    }
}
