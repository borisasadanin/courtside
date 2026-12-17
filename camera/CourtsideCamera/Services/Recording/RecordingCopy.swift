import AVFoundation
import Photos

/// Joins a recording's pieces into one film, without encoding it again (#284).
///
/// A piece at a time, so the phone needs room for the film and ten seconds more,
/// not for the match twice over.
enum RecordingCopy {
    enum Failure: LocalizedError {
        case noRoom(needed: Int64)
        case nothing
        case failed(String)
        case photosDenied
        case unavailable

        var errorDescription: String? {
            switch self {
            case .noRoom(let needed):
                return "Kopian behöver \(RecordingSpace.size(needed)) ledigt på telefonen. Frigör utrymme och försök igen."
            case .nothing: return "Inspelningen har ingen film att spara."
            case .failed(let why): return "Kopian kunde inte göras. \(why)"
            case .unavailable: return "Inspelningen är inte längre tillgänglig för kopiering."
            case .photosDenied: return "Appen får inte spara i Bilder. Ändra under Inställningar → Courtside Kamera, eller spara i Filer."
            }
        }
    }

    static var folder: URL { FileManager.default.temporaryDirectory.appendingPathComponent("copies", isDirectory: true) }

    /// Copies left by a crash, or by a save that was never finished.
    static func clean() { try? FileManager.default.removeItem(at: folder) }

    static func needed(_ manifest: RecordingManifest) -> Int64 {
        Int64(Double(manifest.totalBytes) * 1.02) + RecordingSpace.reserve
    }

    /// "Hemmalaget – Gästerna 2026-12-14.mp4"
    static func fileName(_ manifest: RecordingManifest) -> String {
        let title = MatchInProgress.Match.title(manifest.team, manifest.opponent)
        let safe = title.components(separatedBy: CharacterSet(charactersIn: "/\\:?%*|\"<>").union(.newlines)).joined(separator: "-")
        return "\(safe) \(manifest.matchDate).mp4"
    }

    static func make(
        _ manifest: RecordingManifest, from recording: URL, free: Int64?,
        progress: @escaping @Sendable (Double) -> Void
    ) async throws -> URL {
        let pieces = manifest.parts.flatMap { part in part.pieces.map { (part, $0) } }
        guard !pieces.isEmpty else { throw Failure.nothing }
        if let free, free < needed(manifest) { throw Failure.noRoom(needed: needed(manifest)) }

        try FileManager.default.createDirectory(
            at: folder, withIntermediateDirectories: true,
            attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication]
        )
        let output = folder.appendingPathComponent(fileName(manifest))
        let scratch = folder.appendingPathComponent("piece-\(UUID().uuidString).mp4")
        try? FileManager.default.removeItem(at: output)
        defer { try? FileManager.default.removeItem(at: scratch) }

        do {
            let joiner = try Joiner(output: output)
            var part = 0
            for (i, (p, piece)) in pieces.enumerated() {
                try Task.checkCancellation()
                let file = recording.appendingPathComponent(RecordingManifest.pieceFile(part: p.n, piece: piece.n))
                let data = try Data(contentsOf: file)
                if p.n != part {
                    // What the tracks are is in the part's first file, which
                    // needs a piece after it to be read.
                    let first = recording.appendingPathComponent(RecordingManifest.initFile(part: p.n))
                    try (Data(contentsOf: first) + data).write(to: scratch)
                    try await joiner.begin(scratch)
                    part = p.n
                }
                try await joiner.append(data)
                progress(Double(i + 1) / Double(pieces.count))
            }
            try await joiner.finish()
            return output
        } catch {
            try? FileManager.default.removeItem(at: output)
            if error is CancellationError || error is Failure { throw error }
            throw Failure.failed(error.localizedDescription)
        }
    }

    /// Moves the film to Bilder.
    @MainActor
    static func saveToPhotos(_ url: URL, checkPermission: () throws -> Void) async throws {
        let status = await PHPhotoLibrary.requestAuthorization(for: .addOnly)
        guard status == .authorized || status == .limited else { throw Failure.photosDenied }
        // The photographer may have left the permission dialog open.
        try checkPermission()
        try await PHPhotoLibrary.shared().performChanges {
            let options = PHAssetResourceCreationOptions()
            options.shouldMoveFile = true
            options.originalFilename = url.lastPathComponent
            PHAssetCreationRequest.forAsset().addResource(with: .video, fileURL: url, options: options)
        }
        try? FileManager.default.removeItem(at: url)
    }
}

/// Finds the samples in a piece of fragmented MP4.
///
/// `AVAssetReader` gives a piece read on its own times from zero, and loses sound
/// at its edges. The file says exactly what is in it, so read that.
struct Fragment {
    struct Sample {
        let data: Range<Int>
        /// In the track's time scale, from the start of the part.
        let decodeTime: Int64
        let duration: Int64
        /// How much later than decoded it is shown.
        let showAfter: Int64
        let isKeyFrame: Bool
    }

    private(set) var samples: [CMPersistentTrackID: [Sample]] = [:]

    init(_ data: Data) throws {
        for moof in Self.boxes(data, 0..<data.count) where moof.type == "moof" {
            for traf in Self.boxes(data, moof.body) where traf.type == "traf" {
                try read(traf.body, of: data, moofStart: moof.start)
            }
        }
    }

    private struct Malformed: LocalizedError {
        var errorDescription: String? { "En del av inspelningen går inte att läsa." }
    }

    private mutating func read(_ traf: Range<Int>, of data: Data, moofStart: Int) throws {
        let inner = Self.boxes(data, traf)
        guard let header = inner.first(where: { $0.type == "tfhd" }), let time = inner.first(where: { $0.type == "tfdt" }) else {
            throw Malformed()
        }
        var tfhd = Reader(data: data, at: header.body)
        let flags = try tfhd.number(4) & 0xFFFFFF
        let track = CMPersistentTrackID(truncatingIfNeeded: try tfhd.number(4))
        // A position in the whole file means nothing in a piece of it.
        guard flags & 0x1 == 0 else { throw Malformed() }
        if flags & 0x2 != 0 { _ = try tfhd.number(4) }
        let duration = flags & 0x8 != 0 ? try tfhd.number(4) : 0
        let size = flags & 0x10 != 0 ? try tfhd.number(4) : 0
        let sampleFlags = flags & 0x20 != 0 ? try tfhd.number(4) : 0

        var tfdt = Reader(data: data, at: time.body)
        let isLong = try tfdt.number(4) >> 24 == 1
        var at = try tfdt.number(isLong ? 8 : 4)
        var position = moofStart

        for run in inner where run.type == "trun" {
            var trun = Reader(data: data, at: run.body)
            let flags = try trun.number(4) & 0xFFFFFF
            let count = Int(try trun.number(4))
            if flags & 0x1 != 0 { position = moofStart + Int(Int32(truncatingIfNeeded: try trun.number(4))) }
            let firstFlags = flags & 0x4 != 0 ? try trun.number(4) : nil
            for i in 0..<count {
                let duration = flags & 0x100 != 0 ? try trun.number(4) : duration
                let size = Int(flags & 0x200 != 0 ? try trun.number(4) : size)
                var own = flags & 0x400 != 0 ? try trun.number(4) : sampleFlags
                if i == 0, let firstFlags { own = firstFlags }
                let showAfter = flags & 0x800 != 0 ? Int64(Int32(truncatingIfNeeded: try trun.number(4))) : 0
                guard size > 0, position >= 0, position + size <= data.count else { throw Malformed() }
                samples[track, default: []].append(Sample(
                    data: position..<(position + size), decodeTime: at, duration: duration,
                    showAfter: showAfter, isKeyFrame: own & 0x10000 == 0
                ))
                position += size
                at += duration
            }
        }
    }

    private struct Reader {
        let data: Data
        var at: Range<Int>

        mutating func number(_ bytes: Int) throws -> Int64 {
            guard at.count >= bytes else { throw Malformed() }
            defer { at = (at.lowerBound + bytes)..<at.upperBound }
            return data[(data.startIndex + at.lowerBound)..<(data.startIndex + at.lowerBound + bytes)].reduce(0) { $0 << 8 | Int64($1) }
        }
    }

    private static func boxes(_ data: Data, _ range: Range<Int>) -> [(type: String, start: Int, body: Range<Int>)] {
        var found: [(String, Int, Range<Int>)] = []
        var start = range.lowerBound
        while start + 8 <= range.upperBound {
            var reader = Reader(data: data, at: start..<range.upperBound)
            guard var size = try? Int(reader.number(4)), let name = try? reader.number(4) else { break }
            if size == 1 { size = (try? Int(reader.number(8))) ?? 0 }
            if size == 0 { size = range.upperBound - start }
            guard size >= reader.at.lowerBound - start, size <= range.upperBound - start else { break }
            let type = String(decoding: withUnsafeBytes(of: UInt32(truncatingIfNeeded: name).bigEndian, Array.init), as: UTF8.self)
            found.append((type, start, reader.at.lowerBound..<(start + size)))
            start += size
        }
        return found
    }
}

/// Writes compressed picture and sound from one piece after another into one film.
private final class Joiner {
    private struct Track {
        let id: CMPersistentTrackID
        let format: CMFormatDescription
        let scale: CMTimeScale
        let input: AVAssetWriterInput
        let isVideo: Bool
    }

    private let writer: AVAssetWriter
    private var video: AVAssetWriterInput?
    private var audio: AVAssetWriterInput?
    private var tracks: [Track] = []
    private var pictures: [CMSampleBuffer] = []
    private var sounds: [CMSampleBuffer] = []
    private var isNewPart = true
    /// From the part's own time to the film's, in seconds.
    private var offset = 0.0
    /// Where the film ends so far.
    private var end = 0.0

    init(output: URL) throws {
        writer = try AVAssetWriter(outputURL: output, fileType: .mp4)
        writer.shouldOptimizeForNetworkUse = false
    }

    /// A new part: its tracks, which may have another size than the last one's.
    func begin(_ url: URL) async throws {
        let asset = AVURLAsset(url: url)
        tracks = []
        isNewPart = true
        for (type, isVideo) in [(AVMediaType.video, true), (.audio, false)] {
            guard let track = try await asset.loadTracks(withMediaType: type).first,
                  let format = try await track.load(.formatDescriptions).first
            else { continue }
            if writer.status == .unknown {
                let input = AVAssetWriterInput(mediaType: type, outputSettings: nil, sourceFormatHint: format)
                if isVideo {
                    input.transform = try await track.load(.preferredTransform)
                    video = input
                } else {
                    audio = input
                }
                writer.add(input)
            }
            // Sound in a later part when the first had none: the film goes on without.
            guard let input = isVideo ? video : audio else { continue }
            tracks.append(Track(
                id: track.trackID, format: format, scale: try await track.load(.naturalTimeScale), input: input, isVideo: isVideo
            ))
        }
        if writer.status == .unknown {
            guard !tracks.isEmpty, writer.startWriting() else { throw writer.error ?? RecordingCopy.Failure.nothing }
            writer.startSession(atSourceTime: .zero)
        }
    }

    func append(_ data: Data) async throws {
        let fragment = try Fragment(data)
        let found = tracks.compactMap { track in fragment.samples[track.id].map { (track, $0) } }
        guard let first = found.map({ Double($1[0].decodeTime) / Double($0.scale) }).min() else {
            throw RecordingCopy.Failure.nothing
        }
        // Pauses and lost pieces are left out. Otherwise the times of the part
        // are kept as they are, so the seams stay exact.
        if isNewPart || first + offset - end > 0.5 {
            offset = end - first
            isNewPart = false
        }
        for (track, samples) in found {
            // Sound in blocks of about a quarter of a second, pictures one by one.
            for group in stride(from: 0, to: samples.count, by: track.isVideo ? 1 : 12) {
                let part = Array(samples[group..<min(group + (track.isVideo ? 1 : 12), samples.count)])
                let buffer = try make(part, of: track, from: data)
                if track.isVideo { pictures.append(buffer) } else { sounds.append(buffer) }
                end = max(end, (Self.time(buffer) + CMSampleBufferGetDuration(buffer)).seconds)
            }
        }
        try await write(all: false)
    }

    /// Hands over what is waiting. The writer decides which track it wants next,
    /// to lay picture and sound side by side, and takes nothing of the other
    /// meanwhile. So go by what it is ready for, and read another piece as soon
    /// as one track has run out.
    private func write(all: Bool) async throws {
        while true {
            if all {
                if pictures.isEmpty { finish(&video) }
                if sounds.isEmpty { finish(&audio) }
                if pictures.isEmpty, sounds.isEmpty { return }
            }
            if let input = video, input.isReadyForMoreMediaData, let sample = pictures.first {
                try append(sample, to: input)
                pictures.removeFirst()
            } else if let input = audio, input.isReadyForMoreMediaData, let sample = sounds.first {
                try append(sample, to: input)
                sounds.removeFirst()
            } else if !all, (video != nil && pictures.isEmpty) || (audio != nil && sounds.isEmpty) {
                return
            } else {
                guard writer.status == .writing else { throw writer.error ?? RecordingCopy.Failure.nothing }
                try await Task.sleep(for: .milliseconds(5))
            }
        }
    }

    private func append(_ sample: CMSampleBuffer, to input: AVAssetWriterInput) throws {
        guard input.append(sample) else { throw writer.error ?? RecordingCopy.Failure.nothing }
    }

    private func finish(_ input: inout AVAssetWriterInput?) {
        input?.markAsFinished()
        input = nil
    }

    func finish() async throws {
        guard writer.status == .writing else { throw writer.error ?? RecordingCopy.Failure.nothing }
        try await write(all: true)
        await writer.finishWriting()
        guard writer.status == .completed else { throw writer.error ?? RecordingCopy.Failure.nothing }
    }

    private func make(_ samples: [Fragment.Sample], of track: Track, from data: Data) throws -> CMSampleBuffer {
        var bytes = Data()
        for sample in samples { bytes += data[(data.startIndex + sample.data.lowerBound)..<(data.startIndex + sample.data.upperBound)] }
        let block = try CMBlockBuffer(length: bytes.count)
        try bytes.withUnsafeBytes { try block.replaceDataBytes(with: $0) }
        // The part's offset in whole steps of the track's scale, so that the
        // distance between samples never changes.
        let offset = Int64((self.offset * Double(track.scale)).rounded())
        let timings = samples.map {
            CMSampleTimingInfo(
                duration: CMTime(value: $0.duration, timescale: track.scale),
                presentationTimeStamp: CMTime(value: $0.decodeTime + $0.showAfter + offset, timescale: track.scale),
                decodeTimeStamp: track.isVideo ? CMTime(value: $0.decodeTime + offset, timescale: track.scale) : .invalid
            )
        }
        let buffer = try CMSampleBuffer(
            dataBuffer: block, formatDescription: track.format, numSamples: samples.count,
            sampleTimings: timings, sampleSizes: samples.map(\.data.count)
        )
        if track.isVideo, !samples[0].isKeyFrame,
           let all = CMSampleBufferGetSampleAttachmentsArray(buffer, createIfNecessary: true) as? [NSMutableDictionary] {
            all.first?[kCMSampleAttachmentKey_NotSync] = true
            all.first?[kCMSampleAttachmentKey_DependsOnOthers] = true
        }
        return buffer
    }

    private static func time(_ sample: CMSampleBuffer) -> CMTime {
        let decode = CMSampleBufferGetDecodeTimeStamp(sample)
        return decode.isValid ? decode : CMSampleBufferGetPresentationTimeStamp(sample)
    }
}
