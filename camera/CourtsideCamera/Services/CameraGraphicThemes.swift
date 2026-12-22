import Foundation

/// A separate build-time opt-in for the unverified camera-to-HLS path.
enum CameraGraphicsTrial {
    static var enabled: Bool {
        (Bundle.main.object(forInfoDictionaryKey: "CourtsideCameraGraphicsTrial") as? String) == "YES"
    }

    static func startOption(matchId: String?, enabled: Bool = enabled,
                            hasPi: () -> Bool = { (try? CameraPiPairing())?.selected != nil },
                            theme: () -> String? = { CameraGraphicThemes().selection }) -> CameraGraphicsStart? {
        guard enabled, let matchId, !matchId.isEmpty, hasPi() else { return nil }
        return CameraGraphicsStart(theme: theme())
    }
}

struct CameraGraphicsStart: Equatable {
    let theme: String?
}

struct CameraGraphicTheme: Codable, Identifiable, Equatable {
    let id: String
    let name: String
}

struct CameraGraphicThemeCatalog: Codable {
    let themes: [CameraGraphicTheme]
    let version: String
}

/// The empty string means that the club chooses the theme.
struct CameraGraphicThemes {
    private static let key = "camera_graphic_theme"
    var defaults: UserDefaults = .standard

    var selection: String {
        get { defaults.string(forKey: Self.key) ?? "" }
        nonmutating set { defaults.set(newValue, forKey: Self.key) }
    }

    static func load(api: APIService = .shared) async throws -> CameraGraphicThemeCatalog {
        guard let club = api.apiUrl else { throw APIError.notPaired }
        let response = try await api.call("GET", "/api/camera/graphics/themes", to: club, timeout: 5)
        guard response.status == 200 else { throw APIService.refusal(response.data, response.status) }
        return try JSONDecoder().decode(CameraGraphicThemeCatalog.self, from: response.data)
    }
}
