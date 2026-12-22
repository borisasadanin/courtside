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
        enum Kind: String, Codable { case clip, pause, resume, result, live, drop, reduced, piReading, piLost, graphic }

        /// Historical data only. Never contains Pi connection credentials.
        struct PiReading: Codable, Equatable {
            var sampleId: Int64
            var timebaseId: String
            var sampleTimeMs: Int64
            var home: Int?
            var away: Int?
            var period: Int?
            var clockHundredths: Int?
            var clockDirection: Int?
            var clockStep: Int?
            var uncertainty: Double?
            var matchTimeMs: Int? = nil
            var clockAgeMs: Int? = nil
        }

        struct Graphic: Codable, Equatable {
            var version: Int
            var matchId: String
            var cameraId: String
            var type: String
            var matchTimeMs: Int
            var durationMs: Int?
            var targetId: String?
            var timebaseId: String? = nil
            var reason: String? = nil
        }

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
        /// Host monotonic seconds at the original observation, when available.
        var monotonicTime: Double?
        var piReading: PiReading?
        var graphic: Graphic?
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

    /// The most parts the platform takes, and the highest number one may have.
    static let maxParts = 500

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

extension RecordingManifest {
    /// Written before a field existed, or by another version of the app: what can
    /// be told without it must not hide the whole match.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        version = try c.decodeIfPresent(Int.self, forKey: .version) ?? 1
        recordingId = try c.decode(String.self, forKey: .recordingId)
        sentAt = try c.decodeIfPresent(Date.self, forKey: .sentAt)
        final = try c.decodeIfPresent(Bool.self, forKey: .final) ?? false
        streamIds = try c.decodeIfPresent([String].self, forKey: .streamIds) ?? []
        mode = try c.decodeIfPresent(Mode.self, forKey: .mode) ?? (streamIds.isEmpty ? .local : .live)
        matchId = try c.decodeIfPresent(String.self, forKey: .matchId)
        cameraName = try c.decodeIfPresent(String.self, forKey: .cameraName) ?? "Kamera"
        team = try c.decodeIfPresent(String.self, forKey: .team) ?? ""
        opponent = try c.decodeIfPresent(String.self, forKey: .opponent) ?? ""
        startedAt = try c.decode(Date.self, forKey: .startedAt)
        matchDate = try c.decodeIfPresent(String.self, forKey: .matchDate) ?? ScheduledMatch.day(startedAt)
        endedAt = try c.decodeIfPresent(Date.self, forKey: .endedAt)
        parts = try c.decode([Part].self, forKey: .parts)
        events = try c.decodeIfPresent([Event].self, forKey: .events) ?? []
        liveQuality = try c.decodeIfPresent(String.self, forKey: .liveQuality)
    }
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
    /// Whether the manifest just sent in is what the platform now has. False when
    /// it could not be taken in at that moment. An older platform does not say.
    var manifestAccepted: Bool?
}
