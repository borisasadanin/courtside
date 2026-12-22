import AVFoundation
import HaishinKit
import RTMPHaishinKit

/// Decides where a broadcast starts, so that picture and sound start at the
/// same moment.
///
/// RTMPStream counts the time of the picture from the first frame it gets and
/// the time of the sound from the first sound it gets. A stabilized picture
/// arrives late (up to a second or so) while the sound does not, so the first
/// frame shows an earlier moment than the first sound, and everything after it
/// would be out of sync by that much for as long as the connection lasts.
///
/// The sound is therefore kept until the first frame arrives, and sent from
/// that frame's moment. Holding the picture back until it catches up with the
/// sound would also work, but then the server would get only sound at first,
/// and might take the broadcast for one without a picture.
///
/// Pure logic on capture times in seconds: `Audio` is whatever is to be sent.
struct SyncedStart<Audio> {
    /// How much sound is kept while waiting for the picture.
    static var maxKept: TimeInterval { 5 }
    /// How long the picture waits for a microphone that gives no sound at all.
    static var maxWaitForAudio: TimeInterval { 2 }

    enum VideoDecision {
        /// Not yet: the connection is not up, or there is no sound this early.
        case drop
        /// Send the frame, after this sound.
        case send(audioFirst: [Audio])
    }

    private var kept: [(time: TimeInterval, audio: Audio)] = []
    private var isPublishing = false
    private var firstVideoWhilePublishing: TimeInterval?
    /// The capture time of the first frame sent. Nil until then.
    private(set) var startTime: TimeInterval?

    /// The connection is up: the next frame may start the broadcast.
    mutating func publishingStarted() {
        isPublishing = true
    }

    /// Returns whether to send the sound now. `time` is when it begins.
    mutating func shouldSend(_ audio: Audio, time: TimeInterval, duration: TimeInterval) -> Bool {
        if let startTime {
            return Self.belongs(time, duration, after: startTime)
        }
        kept.append((time, audio))
        while let first = kept.first, time - first.time > Self.maxKept {
            kept.removeFirst()
        }
        return false
    }

    mutating func decide(videoTime time: TimeInterval, audioDuration: TimeInterval) -> VideoDecision {
        if startTime != nil { return .send(audioFirst: []) }
        guard isPublishing else { return .drop }

        let waitingSince = firstVideoWhilePublishing ?? time
        firstVideoWhilePublishing = waitingSince
        if let earliest = kept.first {
            // No sound from this far back, so start with a later frame.
            guard earliest.time <= time else { return .drop }
        } else if time - waitingSince < Self.maxWaitForAudio {
            return .drop
        }

        startTime = time
        defer { kept = [] }
        return .send(audioFirst: kept.filter { Self.belongs($0.time, audioDuration, after: time) }.map(\.audio))
    }

    /// Sound comes in blocks of about 20 ms. The one that straddles the start
    /// goes with whichever side most of it is on.
    private static func belongs(_ time: TimeInterval, _ duration: TimeInterval, after start: TimeInterval) -> Bool {
        time + duration / 2 >= start
    }
}

/// Sits between the mixer and an RTMPStream and applies `SyncedStart`. One per
/// connection: every reconnect and every Återuppta starts over.
///
/// Add it to the mixer in place of the stream. Call `prime` just before
/// publishing, `publishingStarted` right after, and `finish` when done.
final class SyncedStreamOutput: MediaMixerOutput, @unchecked Sendable {
    private enum Sample {
        case video(CMSampleBuffer)
        case audio(AVAudioPCMBuffer, AVAudioTime)
    }

    var videoTrackId: UInt8? { UInt8.max }
    var audioTrackId: UInt8? { UInt8.max }

    private let stream: RTMPStream
    private let graphicCapture: CameraGraphicCapture?
    private let queue: AsyncStream<Sample>.Continuation
    private let sender: Task<Void, Never>

    private let lock = NSLock()
    private var start = SyncedStart<(AVAudioPCMBuffer, AVAudioTime)>()
    private var audioDuration: TimeInterval = 1024 / 48_000
    /// The newest of each, only kept until `prime` has used them.
    private var newestVideo: CMSampleBuffer?
    private var newestAudio: (AVAudioPCMBuffer, AVAudioTime)?
    private var isPrimed = false
    private var waitingForMicrophone = false
    private var silence: LeadingSilence?

    init(stream: RTMPStream, graphicCapture: CameraGraphicCapture? = nil, bitrate: Int = 0,
         firstGraphicFrame: (@Sendable (CameraGraphicCapture.Frame) -> Void)? = nil) {
        self.stream = stream
        self.graphicCapture = graphicCapture
        let policy: AsyncStream<Sample>.Continuation.BufferingPolicy = graphicCapture == nil ? .unbounded : .bufferingNewest(90)
        let (samples, queue) = AsyncStream.makeStream(of: Sample.self, bufferingPolicy: policy)
        self.queue = queue
        // One at a time, so nothing overtakes the start.
        sender = Task {
            var encoder = graphicCapture.map { _ in CameraGraphicEncoder(bitRate: bitrate) }
            var hasSentAVC = false
            var lastMetadataTime: TimeInterval = -.infinity
            for await sample in samples {
                guard !Task.isCancelled else { return }
                switch sample {
                case .video(let buffer):
                    guard let trial = encoder, let graphicCapture else { await stream.append(buffer); continue }
                    guard let compressed = await trial.encode(buffer) else {
                        graphicCapture.forwarded(nil)
                        // Choose a codec path per connection. A failed first
                        // sample may use the normal encoder; switching later
                        // would mix two codec configurations mid-broadcast.
                        if !hasSentAVC && !Task.isCancelled {
                            encoder = nil
                            await stream.append(buffer)
                        }
                        continue
                    }
                    guard !Task.isCancelled else { return }
                    hasSentAVC = true
                    let pts = compressed.presentationTimeStamp.seconds
                    if pts - lastMetadataTime >= 0.19 || pts < lastMetadataTime {
                        let (state, frame) = graphicCapture.metadata(for: pts, now: ProcessInfo.processInfo.systemUptime)
                        let tagged = CameraScoreboardSample.inserting(state, into: compressed)
                        await stream.append(tagged)
                        lastMetadataTime = pts
                        if tagged !== compressed, graphicCapture.forwarded(frame), let frame { firstGraphicFrame?(frame) }
                    } else {
                        await stream.append(compressed)
                    }
                case .audio(let buffer, let when): await stream.append(buffer, when: when)
                }
            }
        }
    }

    /// Shows the stream what picture and sound look like, which it tells the
    /// server when publishing begins. Nothing is sent. Waits a moment for a
    /// camera that has just started, but goes ahead without it.
    func prime(timeout: TimeInterval = 2) async {
        let deadline = Date().addingTimeInterval(timeout)
        while lock.withLock({ newestVideo == nil }), Date() < deadline, !Task.isCancelled {
            try? await Task.sleep(for: .milliseconds(50))
        }
        let (video, audio) = lock.withLock {
            defer { (isPrimed, newestVideo, newestAudio) = (true, nil, nil) }
            return (newestVideo, newestAudio)
        }
        if let video, graphicCapture == nil { await stream.append(video) }
        if let audio { await stream.append(audio.0, when: audio.1) }
    }

    func publishingStarted() {
        lock.withLock { start.publishingStarted() }
    }

    func finish() {
        queue.finish()
        sender.cancel()
    }

    // MARK: MediaMixerOutput

    func mixer(_ mixer: MediaMixer, didOutput sampleBuffer: CMSampleBuffer) {
        lock.withLock {
            if !isPrimed { newestVideo = sampleBuffer }
            let time = sampleBuffer.presentationTimeStamp.seconds
            let firstFrame = start.startTime == nil
            guard case .send(let audioFirst) = start.decide(videoTime: time, audioDuration: audioDuration) else { return }
            if firstFrame, audioFirst.isEmpty {
                waitingForMicrophone = true
                silence = LeadingSilence(start: time)
            }
            if waitingForMicrophone {
                silence?.fill(until: time) { queue.yield(.audio($0, $1)) }
            }
            for (buffer, when) in audioFirst { queue.yield(.audio(buffer, when)) }
            queue.yield(.video(sampleBuffer))
        }
    }

    func mixer(_ mixer: MediaMixer, didOutput buffer: AVAudioPCMBuffer, when: AVAudioTime) {
        lock.withLock {
            if !isPrimed { newestAudio = (buffer, when) }
            audioDuration = Double(buffer.frameLength) / buffer.format.sampleRate
            let time = AVAudioTime.seconds(forHostTime: when.hostTime)
            if start.shouldSend((buffer, when), time: time, duration: audioDuration) {
                if waitingForMicrophone {
                    silence?.fill(until: time) { queue.yield(.audio($0, $1)) }
                    waitingForMicrophone = false
                }
                // The microphone may count from its own start, unrelated to
                // the sample counter used while it was absent.
                let aligned = silence?.aligned(when, rate: buffer.format.sampleRate) ?? when
                queue.yield(.audio(buffer, aligned))
            }
        }
    }

    func selectTrack(_ id: UInt8?, mediaType: CMFormatDescription.MediaType) async {}
}

/// RTMP starts the audio clock at the first encoded block, even if video has
/// already been playing for minutes. Feed silence as the picture advances,
/// then bridge the stabilization delay up to the first microphone block.
private struct LeadingSilence {
    private static let rate = 48_000.0
    private static let frames = 1024
    private let start: Double
    private var sent = 0
    private let buffer: AVAudioPCMBuffer

    init?(start: Double) {
        self.start = start
        guard let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: Self.rate, channels: 1, interleaved: true),
              let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(Self.frames)) else { return nil }
        buffer.frameLength = buffer.frameCapacity
        buffer.int16ChannelData![0].update(repeating: 0, count: Self.frames)
        self.buffer = buffer
    }

    mutating func fill(until time: Double, send: (AVAudioPCMBuffer, AVAudioTime) -> Void) {
        while Double(sent + Self.frames) <= (time - start) * Self.rate {
            let when = AVAudioTime(
                hostTime: AVAudioTime.hostTime(forSeconds: start + Double(sent) / Self.rate),
                sampleTime: AVAudioFramePosition(sent), atRate: Self.rate
            )
            send(buffer, when)
            sent += Self.frames
        }
    }

    func aligned(_ when: AVAudioTime, rate: Double) -> AVAudioTime {
        let offset = AVAudioTime.seconds(forHostTime: when.hostTime) - start
        return AVAudioTime(hostTime: when.hostTime, sampleTime: AVAudioFramePosition((offset * rate).rounded()), atRate: rate)
    }
}
