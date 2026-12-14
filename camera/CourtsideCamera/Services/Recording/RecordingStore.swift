import Foundation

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
    var isSafeToDelete: Bool { status?.state == .done || status?.state == .notNeeded }
}

/// The recordings on this phone, one folder each: `recording.json` and the pieces.
///
/// The folder is never backed up to iCloud, and its files can be read once the
/// phone has been unlocked after a restart, so an upload goes on while it is locked.
@MainActor
final class RecordingStore: ObservableObject {
    static let shared = RecordingStore()

    /// Newest first.
    @Published private(set) var recordings: [StoredRecording] = []

    let root: URL

    init(root: URL? = nil) {
        self.root = root ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Recordings", isDirectory: true)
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

    func add(_ recording: StoredRecording) throws {
        try FileManager.default.createDirectory(at: folder(recording.id), withIntermediateDirectories: true)
        recordings.insert(recording, at: 0)
        try save(recording)
    }

    /// Change a recording and write it down at once, so a crash loses nothing.
    func update(_ id: String, _ change: (inout StoredRecording) -> Void) {
        guard let i = recordings.firstIndex(where: { $0.id == id }) else { return }
        var recording = recordings[i]
        change(&recording)
        guard recording != recordings[i] else { return }
        recordings[i] = recording
        try? save(recording)
    }

    /// Delete a recording's files for good.
    func delete(_ id: String) throws {
        let url = folder(id)
        if FileManager.default.fileExists(atPath: url.path) {
            try FileManager.default.removeItem(at: url)
        }
        recordings.removeAll { $0.id == id }
    }

    /// Delete the picture and sound but keep the entry, for a recording the
    /// platform no longer needs (#293).
    func deleteFiles(_ id: String) {
        guard self[id]?.hasFiles == true else { return }
        let folders = (try? FileManager.default.contentsOfDirectory(at: folder(id), includingPropertiesForKeys: nil)) ?? []
        for url in folders where url.lastPathComponent != "recording.json" {
            try? FileManager.default.removeItem(at: url)
        }
        update(id) { $0.note { $0.filesDeletedAt = Date() } }
    }

    /// Read the folder again if it could not be read when the app started: an
    /// upload can wake it before the phone has been unlocked after a restart.
    func reloadIfEmpty() {
        if recordings.isEmpty { load() }
    }

    /// What the recordings take on the phone.
    var totalBytes: Int { recordings.reduce(0) { $0 + $1.bytesOnPhone } }

    private func save(_ recording: StoredRecording) throws {
        let data = try RecordingManifest.encoder.encode(recording)
        try data.write(to: url("recording.json", of: recording.id),
                       options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    private func load() {
        let folders = (try? FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)) ?? []
        recordings = folders.compactMap { folder in
            guard let data = try? Data(contentsOf: folder.appendingPathComponent("recording.json")) else { return nil }
            return try? RecordingManifest.decoder.decode(StoredRecording.self, from: data)
        }.sorted { $0.manifest.startedAt > $1.manifest.startedAt }
        recoverAfterCrash()
    }
}
