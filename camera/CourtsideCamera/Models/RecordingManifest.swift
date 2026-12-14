import Foundation

/// The local recording of one match, as it is kept on the phone and sent to the
/// platform. The contract is `docs/local-recording.md`.
struct RecordingManifest: Codable, Equatable {
    enum Mode: String, Codable { case live, local }

    struct Piece: Codable, Equatable {
        let n: Int
        /// Seconds from the start of the part.
        let start: Double
        let duration: Double
        let bytes: Int
    }

    struct Part: Codable, Equatable {
        enum End: String, Codable { case pause, away, camera, quality, space, off, stop, crash }

        let n: Int
        /// The moment of the part's time 0.
        let startedAt: Date
        let quality: String
        let bitrate: Int
        var initBytes: Int
        var pieces: [Piece]
        /// Nil while the part is being recorded.
        var ended: End?

        var duration: Double { pieces.last.map { $0.start + $0.duration } ?? 0 }
    }

    struct Event: Codable, Equatable, Identifiable {
        enum Kind: String, Codable { case clip, pause, resume, result, live, drop, reduced }

        let id: String
        let type: Kind
        let at: Date
        var part: Int?
        var offset: Double?
        var team: String?
        var label: String?
        var pauseType: String?
        var home: Int?
        var away: Int?
        var streamId: String?
    }

    var version = 1
    let recordingId: String
    var sentAt: Date?
    var final = false
    var mode: Mode
    var streamIds: [String]
    var matchId: String?
    var cameraName: String
    var team: String
    var opponent: String
    /// "YYYY-MM-DD", the day of the match where the phone is.
    var matchDate: String
    let startedAt: Date
    var endedAt: Date?
    var parts: [Part]
    var events: [Event]
    var liveQuality: String?

    static func initFile(part: Int) -> String { "p\(part)/init.mp4" }
    static func pieceFile(part: Int, piece: Int) -> String { String(format: "p%d/%05d.m4s", part, piece) }

    /// Every file of the recording with its size, in playing order.
    var files: [(name: String, bytes: Int)] {
        parts.filter { !$0.pieces.isEmpty }.flatMap { part in
            [(Self.initFile(part: part.n), part.initBytes)]
                + part.pieces.map { (Self.pieceFile(part: part.n, piece: $0.n), $0.bytes) }
        }
    }

    var totalBytes: Int { files.reduce(0) { $0 + $1.bytes } }
    var duration: Double { parts.reduce(0) { $0 + $1.duration } }

    /// ISO 8601 with milliseconds, rounded. The formatter cuts them off instead, so
    /// a time read back from disk would lose a millisecond every time it is saved.
    static func timestamp(_ date: Date) -> String { date.addingTimeInterval(0.0005).formatted(iso) }

    static let encoder: JSONEncoder = {
        let e = JSONEncoder()
        e.dateEncodingStrategy = .custom { date, encoder in
            var c = encoder.singleValueContainer()
            try c.encode(timestamp(date))
        }
        return e
    }()

    static let decoder: JSONDecoder = {
        let d = JSONDecoder()
        d.dateDecodingStrategy = .custom { decoder in
            let c = try decoder.singleValueContainer()
            let s = try c.decode(String.self)
            if let date = try? Date(s, strategy: iso) { return date }
            return try Date(s, strategy: .iso8601)
        }
        return d
    }()

    private static let iso = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
}

/// What the platform says about a recording.
struct RecordingStatus: Codable, Equatable {
    enum State: String, Codable { case waiting, processing, done, notNeeded = "not_needed", failed, deleted }

    let recordingId: String
    let state: State
    /// "all" or "none".
    let need: String
    let missing: [String]
    let streamId: String?
    let receivedBytes: Int
    let totalBytes: Int
    let error: String?
}
