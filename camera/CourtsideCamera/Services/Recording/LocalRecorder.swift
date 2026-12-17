import AVFoundation
import HaishinKit
import OSLog

/// Records what the camera sees to the phone, beside the broadcast (#272).
///
/// An output on the same mixer as the broadcast, taking the raw picture and
/// sound, so it goes on when the network is gone. It makes its own video. For
/// "Samma som sändningen" that means a second encoding at the broadcast's
/// quality: one shared encoding for both (#275) would change the live path and
/// has to be measured on a phone first.
///
/// Everything happens on a queue of its own and nothing is ever waited for. When
/// the phone cannot keep up, the recording loses frames, never the broadcast.
///
/// A recording consists of parts (`PartWriter`). A part opens with the first
/// frame that is wanted and has sound from the same moment, and closes exactly
/// at the moment asked for, also when that moment's picture has not arrived yet.
final class LocalRecorder: MediaMixerOutput, @unchecked Sendable {
    enum Event {
        /// A part has begun. `startedAt` is the moment of its time 0.
        case opened(part: Int, startedAt: Date, quality: StreamQuality)
        case initialized(part: Int, bytes: Int)
        case piece(part: Int, RecordingManifest.Piece)
        /// Every piece of the part has been reported.
        case closed(part: Int, RecordingManifest.Part.End)
        /// Writing failed, and `closed` follows. The recorder tries again by itself.
        case failed(part: Int, Error)
    }

    var videoTrackId: UInt8? { UInt8.max }
    var audioTrackId: UInt8? { UInt8.max }

    /// Frames waiting for the queue. The camera has few to lend out, and stops
    /// when they are all taken.
    private static let maxWaiting = 4
    /// How long a part waits for a microphone that gives no sound.
    private static let maxWaitForSound: Double = 2
    /// Sound this late is not coming: the microphone is in someone else's hands.
    private static let maxSoundDelay: Double = 1
    /// The longest a stabilized picture may take to arrive after a pause is asked for.
    private static let maxPictureDelay: Double = 2.5
    /// With no picture for this long the rest is a new part, rather than a frozen picture.
    private static let maxStandstill: Double = 5
    private static let retryAfter: Double = 5
    private static let log = Logger(subsystem: Bundle.main.bundleIdentifier ?? "CourtsideCamera", category: "recording")

    private let folder: URL
    /// Called on the recorder's queue, in order.
    private let report: @Sendable (Event) -> Void
    private let queue = DispatchQueue(label: "se.courtside.recorder", qos: .userInitiated)

    // Shared with the mixer, under the lock.
    private let lock = NSLock()
    private var waiting = 0
    private var skipped = 0
    private var isNeeded = false
    private var spans: [(part: Int, start: Double, end: Double?)] = []
    private var newestVideo: Double?
    private var newestAudio: Double?

    // Only on the queue.
    private var wanted: StreamQuality?
    private var wantedFrom: Double = 0
    private var closing: (reason: RecordingManifest.Part.End, at: Double)?
    private var current: PartWriter?
    /// Closed, but with sound still to come, or still being written.
    private var ending: [(writer: PartWriter, reason: RecordingManifest.Part.End, since: Double)] = []
    private var finishing = 0
    private var idle: [CheckedContinuation<Void, Never>] = []
    private var sound = SoundTrack()
    private var nextPart: Int
    /// The parts that have given a piece. The number of one that has not is used
    /// again: the platform takes at most 500 parts, and a writer that fails every
    /// five seconds would use them up in less than an hour.
    private var partsWithPieces: Set<Int> = []
    private var lastFrame: Double = -.infinity
    private var waitingForSoundSince: Double?
    private var failedAt: Double?
    /// Parts in a row that ended in an error. Each one waits longer before the
    /// next, so a writer that fails after a piece or two does not use up the
    /// numbers the platform allows.
    private var failuresInARow = 0
    private var failedParts: Set<Int> = []
    private var wait: Double { Self.wait(after: failuresInARow) }

    /// 5 s after the first failure, then twice as long each time, at most 5 minutes.
    static func wait(after failures: Int) -> Double { min(retryAfter * pow(2, Double(max(failures - 1, 0))), 300) }

    /// - Parameter nextPart: the number of the first part, higher than any
    ///   already in the folder.
    init(folder: URL, nextPart: Int = 1, report: @escaping @Sendable (Event) -> Void) {
        self.folder = folder
        self.nextPart = nextPart
        self.report = report
    }

    /// The clock the camera and the microphone put on what they deliver.
    static var now: Double { CMClockGetTime(CMClockGetHostTimeClock()).seconds }

    // MARK: Control

    /// Record, in this quality, what is filmed from `time` on. While already
    /// recording, a new quality takes over between two frames.
    func record(_ quality: StreamQuality, from time: Double = LocalRecorder.now) {
        lock.withLock { isNeeded = true }
        queue.async { [self] in
            if wanted == nil { wantedFrom = time }
            wanted = quality
        }
    }

    /// Stop recording at `time`. The picture from just before may still be on
    /// its way, so the part closes when it has arrived, or at once with `now`:
    /// for when the camera is being taken away.
    func close(_ reason: RecordingManifest.Part.End, at time: Double = LocalRecorder.now, now: Bool = false) {
        queue.async { [self] in
            wanted = nil
            waitingForSoundSince = nil
            guard let current, closing == nil || now else { return }
            if now || current.lastFrame >= time {
                let reason = closing?.reason ?? reason
                closing = nil
                closeCurrent(reason, at: current.lastFrame + 1 / 30)
                return
            }
            closing = (reason, time)
            let part = current.n
            queue.asyncAfter(deadline: .now() + Self.maxPictureDelay) { [self] in
                guard let still = self.current, still.n == part, closing != nil else { return }
                closing = nil
                closeCurrent(reason, at: still.lastFrame + 1 / 30)
            }
        }
    }

    /// Returns when everything closed so far is on disk and reported.
    func settle() async {
        await withCheckedContinuation { continuation in
            queue.async { [self] in
                idle.append(continuation)
                resumeIfIdle()
            }
        }
    }

    /// Where in the recording a moment is. Nil when it was not recorded.
    func position(at time: Double) -> (part: Int, offset: Double)? {
        lock.withLock {
            spans.last { $0.start <= time && time < $0.end ?? .infinity }
                .map { ($0.part, time - $0.start + PartWriter.leadIn) }
        }
    }

    /// When the newest picture and sound arrived, by the same clock as `now`.
    var lastArrival: (video: Double?, audio: Double?) {
        lock.withLock { (newestVideo, newestAudio) }
    }

    // MARK: MediaMixerOutput

    func mixer(_ mixer: MediaMixer, didOutput sampleBuffer: CMSampleBuffer) {
        let isTaken = lock.withLock {
            newestVideo = Self.now
            guard isNeeded else { return false }
            guard waiting < Self.maxWaiting else {
                skipped += 1
                return false
            }
            waiting += 1
            return true
        }
        guard isTaken else { return }
        queue.async { [self] in
            if let pixels = sampleBuffer.imageBuffer {
                // In a pool: the frame goes back to the camera now, not later.
                autoreleasepool { frame(pixels, time: sampleBuffer.presentationTimeStamp.seconds) }
            }
            lock.withLock { waiting -= 1 }
        }
    }

    func mixer(_ mixer: MediaMixer, didOutput buffer: AVAudioPCMBuffer, when: AVAudioTime) {
        lock.withLock { newestAudio = Self.now }
        queue.async { [self] in
            sound.append(buffer, time: AVAudioTime.seconds(forHostTime: when.hostTime))
            if let current { writeSound(of: current, upTo: current.lastFrame) }
            finishEnded()
        }
    }

    func selectTrack(_ id: UInt8?, mediaType: CMFormatDescription.MediaType) async {}

    // MARK: On the queue

    private func frame(_ pixels: CVPixelBuffer, time: Double) {
        // A camera that has just been changed may begin by repeating itself.
        guard time > lastFrame else { return }
        let previous = lastFrame
        lastFrame = time

        if let closing, time >= closing.at {
            self.closing = nil
            closeCurrent(closing.reason, at: time)
        }
        if let current {
            if !current.isWriting {
                report(.failed(part: current.n, current.error ?? CocoaError(.fileWriteUnknown)))
                fail(current)
            } else if time - previous > Self.maxStandstill {
                closeCurrent(.camera, at: previous + 1 / 30)
            } else if closing == nil, let wanted, wanted != current.quality {
                closeCurrent(.quality, at: time)
            }
        }
        if current == nil { open(for: pixels, at: time) }
        if let current {
            current.append(pixels, time: time)
            writeSound(of: current, upTo: time)
        }
        finishEnded()
    }

    private func open(for pixels: CVPixelBuffer, at time: Double) {
        guard let wanted, time >= wantedFrom else { return }
        if let failedAt, time - failedAt < wait { return }
        guard nextPart <= RecordingManifest.maxParts else {
            // A part more would make the platform refuse the whole recording.
            failedAt = time
            report(.failed(part: nextPart, CocoaError(.fileWriteUnknown)))
            return
        }
        // As in SyncedStart: begin with a frame that has sound from the same moment.
        let since = waitingForSoundSince ?? time
        waitingForSoundSince = since
        if let start = sound.start {
            guard start <= time else { return }
        } else if time - since < Self.maxWaitForSound {
            return
        }
        waitingForSoundSince = nil

        sound.lockFormat()
        let n = nextPart
        let size = CGSize(width: CVPixelBufferGetWidth(pixels), height: CVPixelBufferGetHeight(pixels))
        do {
            current = try PartWriter(
                n: n, quality: wanted, frameSize: size, startTime: time, sound: sound,
                folder: folder.appendingPathComponent("p\(n)", isDirectory: true)
            ) { [weak self] output in
                self?.queue.async { self?.received(output, part: n) }
            }
        } catch {
            failedAt = time
            failuresInARow += 1
            report(.failed(part: n, error))
            report(.closed(part: n, Self.end(for: error)))
            return
        }
        nextPart += 1
        failedAt = nil
        lock.withLock { spans.append((n, time, nil)) }
        report(.opened(part: n, startedAt: Date(timeIntervalSinceNow: time - PartWriter.leadIn - Self.now), quality: wanted))
    }

    private func closeCurrent(_ reason: RecordingManifest.Part.End, at time: Double) {
        guard let writer = current else { return }
        current = nil
        writer.endTime = time
        ending.append((writer, reason, Self.now))
        let skipped = lock.withLock {
            if let i = spans.lastIndex(where: { $0.part == writer.n }) { spans[i].end = time }
            defer { self.skipped = 0 }
            return self.skipped
        }
        if skipped + writer.droppedFrames > 0 {
            Self.log.notice("Part \(writer.n) lost \(skipped + writer.droppedFrames) frames")
        }
        finishEnded()
        // Sound that never comes must not keep the part open.
        queue.asyncAfter(deadline: .now() + 0.5) { [self] in finishEnded() }
    }

    /// Sound from the picture's moment is normally here already. If it is
    /// missing for too long the part gets silence, so the picture is not held up.
    private func writeSound(of writer: PartWriter, upTo time: Double) {
        let available = sound.end ?? -.infinity
        let upTo = min(time, max(available, time - Self.maxSoundDelay))
        // A block at a time, not a few samples.
        if upTo - writer.soundEnd >= 0.02 || upTo >= time { writer.writeSound(from: sound, upTo: upTo) }
        let oldest = ending.map(\.writer.soundEnd).min() ?? .infinity
        sound.drop(before: min(writer.soundEnd, oldest))
    }

    /// Finish the parts that have sound to their very end.
    private func finishEnded() {
        for (writer, reason, since) in ending {
            let end = writer.endTime ?? writer.lastFrame
            guard (sound.end ?? -.infinity) >= end || Self.now - since >= 0.5 || !writer.isWriting else { continue }
            ending.removeAll { $0.writer === writer }
            writer.writeSound(from: sound, upTo: end)
            finishing += 1
            Task {
                await writer.finish()
                queue.async { [self] in
                    // After the pieces, which were handed over before this.
                    finishing -= 1
                    if !partsWithPieces.contains(writer.n) { takeBack(writer.n) }
                    if writer.error == nil, !failedParts.contains(writer.n) { failuresInARow = 0 }
                    report(.closed(part: writer.n, writer.error.map(Self.end) ?? reason))
                    resumeIfIdle()
                }
            }
        }
        resumeIfIdle()
    }

    /// A part that gave nothing has not been.
    private func takeBack(_ n: Int) {
        lock.withLock { spans.removeAll { $0.part == n } }
        // Not if another part has begun since.
        guard nextPart == n + 1 else { return }
        nextPart = n
        try? FileManager.default.removeItem(at: folder.appendingPathComponent("p\(n)", isDirectory: true))
    }

    private func resumeIfIdle() {
        guard finishing == 0, ending.isEmpty, closing == nil else { return }
        idle.forEach { $0.resume() }
        idle = []
    }

    private func received(_ output: PartWriter.Output, part: Int) {
        switch output {
        case .initialized(let bytes): report(.initialized(part: part, bytes: bytes))
        case .piece(let piece):
            partsWithPieces.insert(part)
            report(.piece(part: part, piece))
        case .failed(let error):
            report(.failed(part: part, error))
            if let current, current.n == part { fail(current, error) }
        }
    }

    private func fail(_ writer: PartWriter, _ error: Error? = nil) {
        let error = error ?? writer.error
        Self.log.error("Part \(writer.n) failed: \(error.map { "\($0)" } ?? "unknown", privacy: .public)")
        failedAt = lastFrame
        if failedParts.insert(writer.n).inserted { failuresInARow += 1 }
        closing = nil
        closeCurrent(error.map(Self.end) ?? .crash, at: writer.lastFrame)
    }

    /// `.space` when the phone was full, otherwise `.crash`.
    static func end(for error: Error) -> RecordingManifest.Part.End {
        var next: NSError? = error as NSError
        while let error = next {
            if (error.domain == NSPOSIXErrorDomain && error.code == Int(ENOSPC))
                || (error.domain == NSCocoaErrorDomain && error.code == NSFileWriteOutOfSpaceError)
                || (error.domain == AVFoundationErrorDomain && error.code == AVError.diskFull.rawValue) {
                return .space
            }
            next = error.userInfo[NSUnderlyingErrorKey] as? NSError
        }
        return .crash
    }
}
