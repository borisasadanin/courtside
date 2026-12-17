import Foundation

/// What the phone records while it broadcasts. Can be changed during a match.
enum RecordingChoice: String, CaseIterable, Identifiable, Codable {
    /// In the recording's own quality, normally better than the broadcast.
    case better
    /// In the broadcast's quality, to spare the battery.
    case sameAsLive
    case off

    var id: String { rawValue }

    var label: String {
        switch self {
        case .better: return "Högre kvalitet"
        case .sameAsLive: return "Samma som sändningen"
        case .off: return "Ingen lokal inspelning"
        }
    }
}

/// The photographer's recording settings, kept on the phone.
enum RecordingSettings {
    private static let defaults = UserDefaults.standard
    private static let choiceKey = "courtside_recording_choice"
    private static let qualityKey = "courtside_recording_quality"
    private static let cellularKey = "courtside_upload_cellular"

    /// The setting "Spela in i högre kvalitet än sändningen" is `better` against
    /// `sameAsLive`. On from the start.
    static var choice: RecordingChoice {
        get { defaults.string(forKey: choiceKey).flatMap(RecordingChoice.init) ?? .better }
        set { defaults.set(newValue.rawValue, forKey: choiceKey) }
    }

    /// The recording's quality, for `better` and for "Spela bara in". High from the start.
    static var quality: StreamQuality {
        get { defaults.string(forKey: qualityKey).flatMap(StreamQuality.init) ?? .high }
        set { defaults.set(newValue.rawValue, forKey: qualityKey) }
    }

    /// Whether recordings may be uploaded over mobile data. Wi-Fi only from the start.
    static var allowsCellularUpload: Bool {
        get { defaults.bool(forKey: cellularKey) }
        set { defaults.set(newValue, forKey: cellularKey) }
    }
}
