import CryptoKit
import Foundation

/// What the phone itself remembers about an upload, beside the platform's last answer.
struct UploadProgress: Codable, Equatable {
    /// The manifest the platform has, so it is sent again only when it has changed.
    var sentManifest: String?
    /// The parts and pieces of the manifest the platform has. What it says is
    /// done is done for these files, and only these may be deleted.
    var sentFiles: String?
    /// A change the platform could not take in when it got it (`manifestAccepted`),
    /// how many times it has been tried and when it is worth trying again.
    var refusedManifest: String?
    var refusals: Int?
    var announceAgainAt: Date?
    /// How many times the platform has missed files that its storage had taken,
    /// and when they may be sent again.
    var resends: Int?
    var resendAt: Date?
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
    /// What was still on the phone after that: pieces the platform was never told
    /// about. They are not deleted until the photographer says so.
    var leftBytes: Int?
    /// The files are being deleted: "all" that is on the phone, or the "known"
    /// ones. Written down first, so a deletion cut off is finished at the next start.
    var deleting: String?
    /// The viewers have been told that the rest of a broadcast match comes
    /// afterwards (#301), which has to be taken back if it is deleted.
    var promisedRest: Bool?
    /// The match on which viewers were told, independent of a later correction.
    var noticeMatchId: String?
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
        return hash(m)
    }

    /// The same for the same files.
    static func filesFingerprint(_ manifest: RecordingManifest) -> String {
        hash(manifest.files.map { "\($0.name) \($0.bytes)" })
    }

    private static func hash(_ value: some Encodable) -> String {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = RecordingManifest.encoder.dateEncodingStrategy
        encoder.outputFormatting = .sortedKeys
        let data = (try? encoder.encode(value)) ?? Data()
        return SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    /// How long to wait before a change the platform did not take in is sent
    /// again. Nil when there is no point: only a manifest that was overtaken by an
    /// older one, or by a clock that was set back, is accepted later. A match that
    /// has been removed stays removed.
    static func waitAfterRefusal(_ times: Int) -> TimeInterval? { [1: 60, 2: 900][times] }

    /// How long to wait before files that have been taken and are missing all the
    /// same are sent again. At once the first time: files do get lost. After that
    /// something is wrong, and a whole match an hour is a lot of mobile data.
    static func waitBeforeResending(_ times: Int, _ backoff: [TimeInterval]) -> TimeInterval {
        guard times > 1 else { return 0 }
        guard times - 2 >= backoff.count else { return backoff[times - 2] }
        return min(6 * 3600, (backoff.last ?? 300) * pow(2, Double(times - 1 - backoff.count)))
    }
}

extension StoredRecording {
    /// What the recording takes on the phone now.
    var bytesOnPhone: Int { upload?.filesDeletedAt == nil ? manifest.totalBytes : upload?.leftBytes ?? 0 }
    /// Whether it can be uploaded or copied.
    var hasFiles: Bool { upload?.filesDeletedAt == nil }

    /// Something was changed here that the platform does not know: which match it
    /// was, or how it ended.
    var hasNews: Bool {
        guard status != nil, let sent = upload?.sentManifest else { return false }
        let now = UploadPlan.fingerprint(manifest)
        return now != sent && !(hasGivenUpNews && upload?.refusedManifest == now)
    }

    /// The platform has said no to the change, and will not say anything else.
    var hasGivenUpNews: Bool { upload?.refusals != nil && upload?.announceAgainAt == nil }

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
        hasFiles && permitsExport(apiUrl: apiUrl, clubAllows: clubAllows)
    }

    /// A finished copy no longer needs the source files, but still needs permission.
    func permitsExport(apiUrl: String?, clubAllows: Bool) -> Bool {
        guard isFinished, status?.state != .deleted else { return false }
        return self.apiUrl == apiUrl ? clubAllows : allowsCopies == true
    }

    mutating func note(_ change: (inout UploadProgress) -> Void) {
        var progress = upload ?? UploadProgress()
        change(&progress)
        upload = progress
    }
}
