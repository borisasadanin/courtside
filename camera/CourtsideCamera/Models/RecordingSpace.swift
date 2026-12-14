import Foundation

/// How many matches fit on the phone (#277).
enum RecordingSpace {
    /// A match with its breaks.
    static let matchSeconds: Double = 2 * 3600
    /// What the pieces take on top of picture and sound.
    static let containerOverhead = 1.02
    /// Left alone: the phone needs room of its own. The recording stops here, so
    /// it is also what is not counted on when telling how many matches fit.
    static let reserve: Int64 = 1_000_000_000

    static func bytes(_ quality: StreamQuality, seconds: Double = matchSeconds) -> Int64 {
        Int64(Double(quality.videoBitRate + quality.audioBitRate) / 8 * seconds * containerOverhead)
    }

    static func matches(in free: Int64, _ quality: StreamQuality) -> Int {
        Int(max(0, free - reserve) / bytes(quality))
    }

    /// What iOS can make free for something the user asks for. Nil when it does not say.
    static func free() -> Int64? {
        let folder = URL(fileURLWithPath: NSHomeDirectory())
        let values = try? folder.resourceValues(forKeys: [
            .volumeAvailableCapacityForImportantUsageKey, .volumeAvailableCapacityKey
        ])
        // The simulator answers 0 to the first question.
        if let free = values?.volumeAvailableCapacityForImportantUsage, free > 0 { return free }
        return values?.volumeAvailableCapacity.map(Int64.init)
    }

    /// "Ledigt 12 GB – räcker till cirka 2 matcher i Hög"
    static func describe(free: Int64, _ quality: StreamQuality) -> String {
        let count = matches(in: free, quality)
        let fits: String
        switch count {
        case 0: fits = "räcker inte till en hel match i \(quality.label)"
        case 1: fits = "räcker till cirka 1 match i \(quality.label)"
        case 2...10: fits = "räcker till cirka \(count) matcher i \(quality.label)"
        default: fits = "räcker till mer än 10 matcher i \(quality.label)"
        }
        return "Ledigt \(size(free)) – \(fits)"
    }

    /// The best quality below `quality` that a whole match fits in.
    static func lowerThatFits(_ quality: StreamQuality, free: Int64) -> StreamQuality? {
        StreamQuality.allCases
            .filter { bytes($0) < bytes(quality) && matches(in: free, $0) >= 1 }
            .last
    }

    /// "4,7 GB", "640 MB"
    static func size(_ bytes: Int64) -> String {
        let gb = Double(bytes) / 1e9
        if gb >= 10 { return "\(Int(gb)) GB" }
        if gb >= 1 {
            return gb.formatted(.number.precision(.fractionLength(0...1)).locale(Locale(identifier: "sv_SE"))) + " GB"
        }
        return "\(max(bytes > 0 ? 1 : 0, Int(Double(bytes) / 1e6))) MB"
    }
}

extension RecordingSettings {
    /// The recording's quality on this phone: one that cannot film in 1080p records in 720p.
    static var usableQuality: StreamQuality {
        quality.requires1080p && !StreamQuality.deviceSupports1080p ? .low : quality
    }

    /// What a match is recorded in. Nil when nothing is. `live` is what it is
    /// broadcast in, or nil when it is not.
    ///
    /// "Högre kvalitet" is never lower than the broadcast, whatever the
    /// recording's own quality is set to: the replay would be made worse by it.
    static func recordedQuality(
        choice: RecordingChoice = choice, live: StreamQuality? = .saved, own: StreamQuality = usableQuality
    ) -> StreamQuality? {
        switch choice {
        case .better: return live.map { $0.videoBitRate > own.videoBitRate ? $0 : own } ?? own
        case .sameAsLive: return live ?? own
        case .off: return nil
        }
    }
}
