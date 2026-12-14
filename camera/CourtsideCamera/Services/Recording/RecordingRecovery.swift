import Foundation

extension Notification.Name {
    /// Nothing more is added to a recording. The object is its id.
    static let recordingFinished = Notification.Name("courtside.recordingFinished")
}

/// Putting recordings in order that were not ended by the photographer.
extension RecordingStore {
    /// After a crash: take in the pieces that were written but never noted, and
    /// end the part that was open. The recording itself stays unfinished, so the
    /// photographer can go on with the match. Runs when the folder has been read,
    /// before anything records.
    func recoverAfterCrash() {
        for recording in recordings where !recording.isFinished {
            let folder = folder(recording.id)
            update(recording.id) { stored in
                for i in stored.manifest.parts.indices where stored.manifest.parts[i].ended == nil {
                    Self.adoptPieces(of: &stored.manifest.parts[i], in: folder)
                    stored.manifest.parts[i].ended = .crash
                }
                stored.manifest.dropEmptyParts()
            }
        }
    }

    /// The match is over: nothing more is filmed. Safe to call twice.
    func finish(_ id: String, at time: Date = Date()) {
        guard let recording = self[id], !recording.isFinished else { return }
        guard recording.manifest.parts.contains(where: { !$0.pieces.isEmpty }) else {
            // Nothing was ever recorded, so there is nothing to keep or upload.
            try? delete(id)
            return
        }
        update(id) {
            for i in $0.manifest.parts.indices where $0.manifest.parts[i].ended == nil {
                $0.manifest.parts[i].ended = .crash
            }
            $0.manifest.dropEmptyParts()
            $0.manifest.endedAt = time
            $0.manifest.final = true
            $0.isFinished = true
        }
        // Not at once: this can run while `RecordingStore.shared` is being made,
        // and whoever listens will ask for it.
        DispatchQueue.main.async { NotificationCenter.default.post(name: .recordingFinished, object: id) }
    }

    /// A match nobody ended was over when the last of it was filmed, not now.
    func finishLeftOver(_ id: String) {
        guard let m = self[id]?.manifest else { return }
        finish(id, at: m.parts.map { $0.startedAt.addingTimeInterval($0.duration) }.max() ?? m.startedAt)
    }

    private nonisolated static func adoptPieces(of part: inout RecordingManifest.Part, in folder: URL) {
        let start = folder.appendingPathComponent(RecordingManifest.initFile(part: part.n))
        guard let data = try? Data(contentsOf: start), let track = VideoTrackInfo(initSegment: data) else { return }
        part.initBytes = data.count
        while true {
            let n = (part.pieces.last?.n ?? 0) + 1
            let file = folder.appendingPathComponent(RecordingManifest.pieceFile(part: part.n, piece: n))
            guard let piece = try? Data(contentsOf: file), let span = track.span(of: piece) else { return }
            part.pieces.append(.init(n: n, start: span.start, duration: span.duration, bytes: piece.count))
        }
    }
}

extension RecordingManifest {
    /// A part that never got a piece is not a part.
    mutating func dropEmptyParts() {
        parts.removeAll { $0.ended != nil && $0.pieces.isEmpty }
        for i in events.indices where events[i].part != nil && !parts.contains(where: { $0.n == events[i].part }) {
            (events[i].part, events[i].offset) = (nil, nil)
        }
    }
}
