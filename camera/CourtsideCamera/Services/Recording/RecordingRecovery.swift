import Foundation

extension Notification.Name {
    /// Nothing more is added to a recording. The object is its id.
    static let recordingFinished = Notification.Name("courtside.recordingFinished")
}

/// Putting recordings in order that were not ended by the photographer.
extension RecordingStore {
    /// After a crash: take in the pieces that were written but never noted, and
    /// end the part that was open. The recording itself stays unfinished, so the
    /// photographer can go on with the match. Runs when the folders have been
    /// read, before anything records in them.
    func recoverAfterCrash(_ ids: [String]) {
        for id in ids where self[id]?.isFinished == false { adoptFromDisk(id) }
    }

    /// The match is over: nothing more is filmed. Safe to call twice.
    func finish(_ id: String, at time: Date = Date()) {
        guard let recording = self[id], !recording.isFinished else { return }
        // A piece on disk is a piece of the match, whether or not it was noted.
        adoptFromDisk(id)
        let hasPicture = self[id]?.manifest.parts.contains { !$0.pieces.isEmpty } == true
        guard hasPicture || hasPieces(id) else {
            // Nothing was ever recorded, so there is nothing to keep or upload.
            try? delete(id)
            return
        }
        update(id, flushed: true) {
            $0.manifest.endedAt = time
            $0.manifest.final = true
            $0.isFinished = true
        }
        // Pieces that cannot be read are nothing to upload, but are not thrown
        // away either: the list says that they are there.
        if !hasPicture { deleteFiles(id) }
        // Not at once: this can run while `RecordingStore.shared` is being made,
        // and whoever listens will ask for it.
        DispatchQueue.main.async { NotificationCenter.default.post(name: .recordingFinished, object: id) }
    }

    /// A match nobody ended was over when the last of it was filmed, not now.
    func finishLeftOver(_ id: String) {
        adoptFromDisk(id)
        guard let m = self[id]?.manifest else { return }
        finish(id, at: m.parts.map { $0.startedAt.addingTimeInterval($0.duration) }.max() ?? m.startedAt)
    }

    /// The recording of a match that was not ended, also when the app stopped
    /// before the match had heard of it.
    func recordingId(of match: MatchInProgress.Match) -> String? {
        match.recordingId ?? recordings.first {
            !$0.isFinished && $0.apiUrl == match.apiUrl
                && (match.streamId.map($0.manifest.streamIds.contains) ?? ($0.manifest.mode == .local))
        }?.id
    }

    /// Make the manifest hold every piece there is, and end what is open.
    private func adoptFromDisk(_ id: String) {
        guard let recording = self[id], recording.hasFiles else { return }
        var parts = recording.manifest.parts
        for n in partsOnDisk(id) {
            if let i = parts.firstIndex(where: { $0.n == n }) {
                adoptPieces(of: &parts[i], in: id)
            } else if let part = rebuildPart(n, in: id) {
                parts.append(part)
            }
        }
        for i in parts.indices where parts[i].ended == nil { parts[i].ended = .crash }
        update(id) {
            $0.manifest.parts = parts.sorted { $0.n < $1.n }
            $0.manifest.dropEmptyParts()
        }
    }

    private func adoptPieces(of part: inout RecordingManifest.Part, in id: String) {
        let known = Set(part.pieces.map(\.n))
        let new = piecesOnDisk(id, part: part.n).filter { !known.contains($0) }
        guard !new.isEmpty || part.initBytes == 0,
              let data = try? Data(contentsOf: url(RecordingManifest.initFile(part: part.n), of: id)),
              let track = VideoTrackInfo(initSegment: data)
        else { return }
        part.initBytes = data.count
        for n in new {
            // Half a piece, from the moment of the crash, has no length.
            guard let piece = try? Data(contentsOf: url(RecordingManifest.pieceFile(part: part.n, piece: n), of: id)),
                  let span = track.span(of: piece) else { continue }
            part.pieces.append(.init(n: n, start: span.start, duration: span.duration, bytes: piece.count))
        }
        part.pieces.sort { $0.n < $1.n }
    }

    // MARK: - From the pieces alone

    /// What can be told about a recording whose description is gone. The stars
    /// and the pauses are lost, the match is not.
    func rebuild(_ id: String, apiUrl: String, match: MatchInProgress.Match?) -> StoredRecording {
        let parts = partsOnDisk(id).compactMap { rebuildPart($0, in: id) }
        let startedAt = parts.first?.startedAt ?? match?.startedAt ?? Date()
        return StoredRecording(
            manifest: RecordingManifest(
                recordingId: id, mode: match?.streamId == nil ? .local : .live, streamIds: match?.streamId.map { [$0] } ?? [],
                matchId: match?.matchId, cameraName: match?.cameraName ?? "Kamera", team: match?.team ?? "",
                opponent: match?.opponent ?? "", matchDate: match?.matchDate ?? ScheduledMatch.day(startedAt),
                startedAt: startedAt, parts: parts, events: []
            ),
            apiUrl: apiUrl
        )
    }

    private func rebuildPart(_ n: Int, in id: String) -> RecordingManifest.Part? {
        var part = RecordingManifest.Part(n: n, startedAt: Date(), quality: "", bitrate: 0, initBytes: 0, pieces: [], ended: .crash)
        adoptPieces(of: &part, in: id)
        guard !part.pieces.isEmpty else { return nil }
        // A piece is written the moment it is full, so it says when the part began.
        let began = part.pieces.compactMap { piece -> Date? in
            let path = url(RecordingManifest.pieceFile(part: n, piece: piece.n), of: id).path
            let written = (try? FileManager.default.attributesOfItem(atPath: path))?[.modificationDate] as? Date
            return written?.addingTimeInterval(-piece.start - piece.duration)
        }.min() ?? Date()
        // Which of the three qualities comes closest to what a second takes.
        let rate = Double(part.pieces.reduce(0) { $0 + $1.bytes }) * 8 / part.pieces.reduce(0) { $0 + $1.duration }
        let quality = StreamQuality.allCases.min {
            abs(Foundation.log(Double($0.videoBitRate + $0.audioBitRate) / rate)) < abs(Foundation.log(Double($1.videoBitRate + $1.audioBitRate) / rate))
        } ?? .high
        return .init(
            n: n, startedAt: began, quality: quality.rawValue, bitrate: quality.videoBitRate + quality.audioBitRate,
            initBytes: part.initBytes, pieces: part.pieces, ended: .crash
        )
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
