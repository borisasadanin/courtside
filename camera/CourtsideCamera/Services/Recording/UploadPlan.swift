import CryptoKit
import Foundation

/// What the phone itself remembers about an upload, beside the platform's last answer.
struct UploadProgress: Codable, Equatable {
    /// The manifest the platform has, so it is sent again only when it has changed.
    var sentManifest: String?
    /// The highlights' pieces are up and the platform knows.
    var clipsCompleted: Bool?
    /// Everything is up and the platform has accepted it.
    var completed: Bool?
    /// What went wrong, in words for the photographer. Nil while all is well.
    var error: String?
    /// The platform counts it as another camera's, as when the phone has been
    /// paired again since. Asking again changes nothing, so it is left alone
    /// until the photographer wants to try.
    var isSomebodyElses: Bool?
    /// When the files were deleted, after the platform said they are no longer
    /// needed. The entry stays in the list a while, to say that it went well.
    var filesDeletedAt: Date?
    /// The photographer has been asked which match this is (#299).
    var askedForMatch: Bool?
}

/// Which files go up, and in what order (#287).
enum UploadPlan {
    /// How much picture around a press the platform needs for the clip. It ends at
    /// least 2 s after the press and is about 8 s long, on 2-second segments.
    static let before: Double = 12
    static let after: Double = 6

    /// The files that hold the highlights, with the start of each part they are in.
    static func clipFiles(_ manifest: RecordingManifest) -> Set<String> {
        var files: Set<String> = []
        for event in manifest.events where event.type == .clip {
            guard let offset = event.offset, let part = manifest.parts.first(where: { $0.n == event.part }) else { continue }
            let pieces = part.pieces.filter {
                $0.start < offset + after && $0.start + $0.duration > offset - before
            }
            guard !pieces.isEmpty else { continue }
            files.insert(RecordingManifest.initFile(part: part.n))
            files.formUnion(pieces.map { RecordingManifest.pieceFile(part: part.n, piece: $0.n) })
        }
        return files
    }

    /// `missing` with the highlights first, otherwise in the platform's order.
    static func order(_ missing: [String], clips: Set<String>) -> [String] {
        missing.filter(clips.contains) + missing.filter { !clips.contains($0) }
    }

    /// The manifest as it is sent once the match is over, and fitted to the files
    /// that really are on the phone: a piece that cannot be read would keep the
    /// rest waiting for ever. The broadcast fills the hole instead.
    static func final(_ manifest: RecordingManifest, sizeOf: (String) -> Int?) -> RecordingManifest {
        var m = manifest
        m.final = true
        m.parts = m.parts.compactMap { part in
            guard let initBytes = sizeOf(RecordingManifest.initFile(part: part.n)), initBytes > 0 else { return nil }
            var part = part
            part.initBytes = initBytes
            part.pieces = part.pieces.compactMap { piece in
                guard let bytes = sizeOf(RecordingManifest.pieceFile(part: part.n, piece: piece.n)), bytes > 0 else { return nil }
                return RecordingManifest.Piece(n: piece.n, start: piece.start, duration: piece.duration, bytes: bytes)
            }
            if part.ended == nil { part.ended = .crash }
            return part.pieces.isEmpty ? nil : part
        }
        if m.endedAt == nil {
            m.endedAt = m.parts.last.map { $0.startedAt.addingTimeInterval($0.duration) } ?? m.startedAt
        }
        return m
    }

    /// The same for the same content.
    static func fingerprint(_ manifest: RecordingManifest) -> String {
        var m = manifest
        m.sentAt = nil
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = RecordingManifest.encoder.dateEncodingStrategy
        encoder.outputFormatting = .sortedKeys
        let data = (try? encoder.encode(m)) ?? Data()
        return SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }
}

extension StoredRecording {
    /// What the recording takes on the phone now.
    var bytesOnPhone: Int { upload?.filesDeletedAt == nil ? manifest.totalBytes : 0 }
    var hasFiles: Bool { upload?.filesDeletedAt == nil }

    /// The club should have it and has not got any use of it yet: not uploaded,
    /// or the platform failed with it and it has to be sent again. Not when the
    /// club has deleted the match or had no need of it.
    var isWaitingForUpload: Bool {
        guard hasFiles, !isSafeToDelete, status?.state != .deleted, status?.need != "none" else { return false }
        return upload?.completed != true || status?.state == .failed
    }

    /// Whether a copy may be saved outside the app: what the club says today, or
    /// said at the time for a phone that has moved on to another. Never of a
    /// match the club has deleted, perhaps because somebody in it asked for that.
    func mayBeCopied(apiUrl: String?, clubAllows: Bool) -> Bool {
        guard isFinished, hasFiles, status?.state != .deleted else { return false }
        return self.apiUrl == apiUrl ? clubAllows : allowsCopies == true
    }

    mutating func note(_ change: (inout UploadProgress) -> Void) {
        var progress = upload ?? UploadProgress()
        change(&progress)
        upload = progress
    }
}
