import AVFoundation

/// The stabilization the camera is asked for. The user only sees on and off
/// (`StabilizationSetting`); which of Apple's modes "on" means is decided here.
///
/// More stabilization crops more of the picture and delays it longer, because
/// the camera looks ahead before it delivers a frame.
enum StabilizationMode: String, CaseIterable, Identifiable {
    case standard
    case cinematic
    case cinematicExtended

    var id: String { rawValue }

    var captureMode: AVCaptureVideoStabilizationMode {
        switch self {
        case .standard: return .standard
        case .cinematic: return .cinematic
        case .cinematicExtended: return .cinematicExtended
        }
    }

    /// This mode if the camera has it, otherwise the strongest weaker one, and
    /// `.off` for a camera without stabilization.
    func best(where isSupported: (AVCaptureVideoStabilizationMode) -> Bool) -> AVCaptureVideoStabilizationMode {
        let upToThis = Self.allCases.prefix { $0 != self } + [self]
        return upToThis.reversed().map(\.captureMode).first(where: isSupported) ?? .off
    }
}

/// The user's choice, kept on the phone. On until it is turned off.
enum StabilizationSetting {
    private static let onKey = "courtside_stabilization_on"

    static var isOn: Bool {
        get { UserDefaults.standard.object(forKey: onKey) as? Bool ?? true }
        set { UserDefaults.standard.set(newValue, forKey: onKey) }
    }

    /// What "on" means in the app people use.
    static let defaultMode: StabilizationMode = .standard

    #if DEBUG
    // Only in a build made from Xcode: choose the mode while filming, for the
    // match test that decides `defaultMode` (#241). Goes away with #243.
    private static let testModeKey = "courtside_stabilization_test_mode"

    static var mode: StabilizationMode {
        get {
            UserDefaults.standard.string(forKey: testModeKey).flatMap(StabilizationMode.init) ?? defaultMode
        }
        set { UserDefaults.standard.set(newValue.rawValue, forKey: testModeKey) }
    }
    #else
    static var mode: StabilizationMode { defaultMode }
    #endif
}

extension AVCaptureVideoStabilizationMode {
    /// For the log and the test panel.
    var name: String {
        switch self {
        case .off: return "off"
        case .standard: return "standard"
        case .cinematic: return "cinematic"
        case .cinematicExtended: return "cinematicExtended"
        default: return "mode \(rawValue)"
        }
    }
}
