import Foundation
import OSLog

/// A recording on this phone: what was filmed, and how far its upload has come.
struct StoredRecording: Codable, Identifiable, Equatable {
    var manifest: RecordingManifest
    /// The club it was filmed for. A phone can be paired with another one later.
    var apiUrl: String
    /// What the platform last said. Nil until it has heard of the recording.
    var status: RecordingStatus?
    /// Files the platform's storage has taken.
    var uploaded: Set<String> = []
    /// The match is over: nothing more is added.
    var isFinished = false
    /// What the uploader remembers. Nil until it has begun.
    var upload: UploadProgress?
    /// Whether the club allowed copies outside the app when it was filmed (#283).
    var allowsCopies: Bool?

    var id: String { manifest.recordingId }
    var uploadedBytes: Int { manifest.files.reduce(0) { $0 + (uploaded.contains($1.name) ? $1.bytes : 0) } }
    /// Whether deleting the files loses something the platform does not have.
    var isSafeToDelete: Bool {
        (status?.state == .done || status?.state == .notNeeded) && (upload?.leftBytes ?? 0) == 0
    }
}

extension StoredRecording {
    /// Only what was filmed and for whom is needed. The rest can be found out
    /// again, so a field from another version of the app never hides a match.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        manifest = try c.decode(RecordingManifest.self, forKey: .manifest)
        apiUrl = try c.decode(String.self, forKey: .apiUrl)
        status = (try? c.decodeIfPresent(RecordingStatus.self, forKey: .status)) ?? nil
        uploaded = (try? c.decodeIfPresent(Set<String>.self, forKey: .uploaded)) ?? nil ?? []
        isFinished = (try? c.decodeIfPresent(Bool.self, forKey: .isFinished)) ?? nil ?? manifest.final
        upload = (try? c.decodeIfPresent(UploadProgress.self, forKey: .upload)) ?? nil
        allowsCopies = (try? c.decodeIfPresent(Bool.self, forKey: .allowsCopies)) ?? nil
    }
}

/// The recordings on this phone, one folder each: `recording.json` and the pieces.
///
/// The pieces are the match and `recording.json` only describes them. So when the
/// description is damaged the one before it is used, and when that is gone too a
/// new one is made from the pieces (`rebuild`). Nothing here removes a piece that
/// nobody has asked to have removed or that the platform has not got.
///
/// The folder is never backed up to iCloud, and its files can be read once the
/// phone has been unlocked after a restart, so an upload goes on while it is locked.
@MainActor
final class RecordingStore: ObservableObject {
    static let shared = RecordingStore()

    enum Failure: Error {
        /// The folder already describes a recording, which must not be written over.
        case exists
    }

    /// Newest first.
    @Published private(set) var recordings: [StoredRecording] = []

    let root: URL
    /// The club and the names of a recording whose description is gone.
    private let remember: @MainActor (String) -> (apiUrl: String, match: MatchInProgress.Match?)
    /// Folders that are there but cannot be read yet: before the phone has been
    /// unlocked after a restart. Nil when not even the list of them can.
    private var waiting: Set<String>? = []
    /// Changed, but not written down: the phone was full, for example.
    private var unsaved: Set<String> = []
    static let log = Logger(subsystem: Bundle.main.bundleIdentifier ?? "CourtsideCamera", category: "recording")

    init(root: URL? = nil, remember: (@MainActor (String) -> (apiUrl: String, match: MatchInProgress.Match?))? = nil) {
        self.root = root ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Recordings", isDirectory: true)
        self.remember = remember ?? { id in
            let match = MatchInProgress.shared.match.flatMap { $0.recordingId == id ? $0 : nil }
            return (match?.apiUrl ?? PairingStore.shared.credentials?.apiUrl ?? "", match)
        }
        try? FileManager.default.createDirectory(
            at: self.root, withIntermediateDirectories: true,
            attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication]
        )
        var folder = self.root
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? folder.setResourceValues(values)
        load()
    }

    subscript(id: String) -> StoredRecording? { recordings.first { $0.id == id } }

    nonisolated static func folder(_ id: String, in root: URL) -> URL {
        root.appendingPathComponent(id, isDirectory: true)
    }

    func folder(_ id: String) -> URL { Self.folder(id, in: root) }

    /// Where a file of a recording is, by its name in the manifest ("p1/00001.m4s").
    func url(_ file: String, of id: String) -> URL { folder(id).appendingPathComponent(file) }

    /// Whether the folder holds a match that is not in the list, because it cannot
    /// be read now. Nothing new may be written there.
    func isTaken(_ id: String) -> Bool {
        self[id] == nil && (waiting?.contains(id) ?? true || isDescribed(id) || hasPieces(id))
    }

    private func isDescribed(_ id: String) -> Bool {
        Self.names.contains { FileManager.default.fileExists(atPath: url($0, of: id).path) }
    }

    /// Written down first: a recording that is only in the list would be gone
    /// after a crash, and nobody would know.
    func add(_ recording: StoredRecording) throws {
        guard self[recording.id] == nil, !isDescribed(recording.id) else { throw Failure.exists }
        try FileManager.default.createDirectory(at: folder(recording.id), withIntermediateDirectories: true)
        try save(recording, flushed: true)
        recordings.insert(recording, at: 0)
    }

    /// Put a recording in the list although it cannot be written down now. Its
    /// pieces are on the phone, and it is tried again with every change.
    func addUnsaved(_ recording: StoredRecording) {
        guard self[recording.id] == nil else { return }
        unsaved.insert(recording.id)
        recordings.insert(recording, at: 0)
    }

    /// Change a recording and write it down at once, so a crash loses nothing.
    /// `flushed`: also wait for the disk, at the moments that matter most.
    func update(_ id: String, flushed: Bool = false, _ change: (inout StoredRecording) -> Void) {
        guard let i = recordings.firstIndex(where: { $0.id == id }) else { return }
        var recording = recordings[i]
        change(&recording)
        let isChanged = recording != recordings[i]
        guard isChanged || unsaved.contains(id) else { return }
        if isChanged { recordings[i] = recording }
        write(recording, flushed: flushed)
    }

    /// Try again with what could not be written down.
    func saveUnsaved() {
        for id in unsaved { if let recording = self[id] { write(recording, flushed: false) } else { unsaved.remove(id) } }
    }

    private func write(_ recording: StoredRecording, flushed: Bool) {
        do {
            try save(recording, flushed: flushed)
            unsaved.remove(recording.id)
        } catch {
            if unsaved.insert(recording.id).inserted {
                Self.log.error("Could not write down a recording: \(error.localizedDescription, privacy: .public)")
            }
        }
    }

    /// Export reads the pieces one by one. A pending deletion is still
    /// journaled immediately so a crash cannot strand an uploaded film.
    private var copying: Set<String> = []

    func exportCopy(
        _ id: String, allowed: (StoredRecording) -> Bool, free: Int64?,
        progress: @escaping @Sendable (Double) -> Void,
        deliver: (URL) async throws -> Void
    ) async throws {
        guard let current = self[id], current.hasFiles, allowed(current), copying.insert(id).inserted else {
            throw RecordingCopy.Failure.unavailable
        }
        defer {
            copying.remove(id)
            if let scope = self[id]?.upload?.deleting { deleteFiles(id, everything: scope == "all") }
        }
        let url = try await RecordingCopy.make(current.manifest, from: folder(id), free: free, progress: progress)
        do {
            try Task.checkCancellation()
            guard let latest = self[id], allowed(latest) else { throw RecordingCopy.Failure.unavailable }
            try await deliver(url)
        } catch {
            try? FileManager.default.removeItem(at: url)
            throw error
        }
    }

    /// Delete a recording's files for good.
    func delete(_ id: String) throws {
        let url = folder(id)
        if FileManager.default.fileExists(atPath: url.path) {
            try FileManager.default.removeItem(at: url)
        }
        unsaved.remove(id)
        recordings.removeAll { $0.id == id }
    }

    /// Delete the picture and sound that the platform has, or has said it does
    /// not need, but keep the entry (#293). It can only have said so about files
    /// it was told of. Any other piece stays, and the entry says that it does.
    /// `everything`: the platform has said that it is done with the recording, so
    /// nothing here is needed, also what it was never told about. Otherwise only
    /// the files in the manifest go, and the rest stays and is listed.
    func deleteFiles(_ id: String, everything: Bool = false) {
        guard let recording = self[id], recording.hasFiles || recording.upload?.deleting != nil else { return }
        update(id, flushed: true) { $0.note { $0.deleting = everything ? "all" : "known" } }
        guard !copying.contains(id) else { return }
        if everything {
            for n in partsOnDisk(id) { try? FileManager.default.removeItem(at: url("p\(n)", of: id)) }
        } else {
            // The beginning of a part goes last, and only when no piece needs it.
            for (name, _) in recording.manifest.files where name.hasSuffix(".m4s") {
                try? FileManager.default.removeItem(at: url(name, of: id))
            }
        }
        var left = 0
        for n in partsOnDisk(id) {
            let pieces = piecesOnDisk(id, part: n)
            if pieces.isEmpty {
                try? FileManager.default.removeItem(at: url("p\(n)", of: id))
            } else {
                left += pieces.reduce(0) { $0 + (fileSize(RecordingManifest.pieceFile(part: n, piece: $1), of: id) ?? 0) }
            }
        }
        if left > 0 { Self.log.error("\(left) bytes of a recording were never told to the platform, and stay") }
        update(id, flushed: true) { recording in
            recording.note {
                ($0.filesDeletedAt, $0.leftBytes, $0.deleting) = (Date(), left > 0 ? left : nil, nil)
                // A manifest put together after the files were lost was never the
                // platform's. That it was refused says nothing.
                if everything, $0.sentManifest == nil { ($0.refusedManifest, $0.refusals, $0.announceAgainAt) = (nil, nil, nil) }
            }
        }
    }

    @discardableResult
    func reload() -> [String] {
        waiting?.isEmpty == true ? [] : load()
    }

    /// What the recordings take on the phone.
    var totalBytes: Int { recordings.reduce(0) { $0 + $1.bytesOnPhone } }

    // MARK: - What is on disk

    /// The numbers of the parts that have a folder.
    func partsOnDisk(_ id: String) -> [Int] {
        ((try? FileManager.default.contentsOfDirectory(atPath: folder(id).path)) ?? [])
            .compactMap { $0.hasPrefix("p") ? Int($0.dropFirst()) : nil }.sorted()
    }

    func piecesOnDisk(_ id: String, part: Int) -> [Int] {
        ((try? FileManager.default.contentsOfDirectory(atPath: url("p\(part)", of: id).path)) ?? [])
            .compactMap { $0.hasSuffix(".m4s") ? Int($0.dropLast(4)) : nil }.sorted()
    }

    func hasPieces(_ id: String) -> Bool { partsOnDisk(id).contains { !piecesOnDisk(id, part: $0).isEmpty } }

    func fileSize(_ file: String, of id: String) -> Int? {
        (try? FileManager.default.attributesOfItem(atPath: url(file, of: id).path))?[.size] as? Int
    }

    private static let file = "recording.json"
    /// What was in `file` before the last change.
    private static let backup = "recording.backup.json"
    /// One that could not be understood, kept for whoever wants to look.
    private static let damaged = "recording.damaged.json"
    private static let names = [file, backup]

    private func save(_ recording: StoredRecording, flushed: Bool) throws {
        try SafeFile.write(
            RecordingManifest.encoder.encode(recording), to: url(Self.file, of: recording.id),
            backup: url(Self.backup, of: recording.id), flushed: flushed
        )
    }

    @discardableResult
    private func load() -> [String] {
        let folders: [URL]
        do {
            folders = try FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)
        } catch {
            waiting = nil
            return []
        }
        var notYet: Set<String> = []
        var found: [StoredRecording] = []
        for folder in folders where self[folder.lastPathComponent] == nil {
            let id = folder.lastPathComponent
            // Read before, and not among those that had to wait: the recorder's own.
            if let waiting, !waiting.isEmpty, !waiting.contains(id) { continue }
            switch read(id) {
            case .some(let recording): if let recording { found.append(recording) }
            case .none: notYet.insert(id)
            }
        }
        waiting = notYet
        guard !found.isEmpty else { return [] }
        recordings = (recordings + found).sorted { $0.manifest.startedAt > $1.manifest.startedAt }
        recoverAfterCrash(found.map(\.id))
        // A deletion the app was stopped in the middle of.
        for recording in found { if let scope = recording.upload?.deleting { deleteFiles(recording.id, everything: scope == "all") } }
        saveUnsaved()
        return found.map(\.id)
    }

    /// Nil when it cannot be read yet. `.some(nil)` when there is nothing to keep.
    private func read(_ id: String) -> StoredRecording?? {
        let manager = FileManager.default
        do {
            _ = try manager.contentsOfDirectory(atPath: folder(id).path)
        } catch {
            return Self.isLocked(error) ? .none : .some(nil)
        }
        for name in Self.names where manager.fileExists(atPath: url(name, of: id).path) {
            do {
                let data = try Data(contentsOf: url(name, of: id))
                let recording = try RecordingManifest.decoder.decode(StoredRecording.self, from: data)
                // Named after another folder, it would be mixed up with that one.
                guard recording.id == id else { throw CocoaError(.coderInvalidValue) }
                if name != Self.file {
                    Self.log.error("A recording was read from its backup")
                    unsaved.insert(id)
                }
                return recording
            } catch {
                if Self.isLocked(error) { return .none }
                Self.log.error("\(name, privacy: .public) is damaged: \(error, privacy: .public)")
                // Out of the way, so that it never becomes the backup of a good one.
                try? manager.removeItem(at: url(Self.damaged, of: id))
                try? manager.moveItem(at: url(name, of: id), to: url(Self.damaged, of: id))
            }
        }
        guard hasPieces(id) else { return .some(nil) }
        let known = remember(id)
        Self.log.error("A recording is put together from its pieces")
        unsaved.insert(id)
        // Which club it was filmed for is known only from the match it was. The
        // phone may have been paired with another since.
        return rebuild(id, apiUrl: known.match == nil ? "" : known.apiUrl, match: known.match)
    }

    /// The phone has not been unlocked since it was restarted.
    private static func isLocked(_ error: Error) -> Bool {
        let error = error as NSError
        if error.domain == NSCocoaErrorDomain, error.code == NSFileReadNoPermissionError { return true }
        return error.domain == NSPOSIXErrorDomain && [EPERM, EACCES].contains(Int32(error.code))
    }
}
