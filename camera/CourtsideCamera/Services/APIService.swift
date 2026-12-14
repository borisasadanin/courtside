import Foundation

/// Structured error response from the backend
struct APIErrorResponse: Decodable {
    let error: String
    let message: String?
}

enum APIError: LocalizedError {
    case invalidResponse
    case serverError(Int, String?)
    case restreamerNotReady(String)
    case decodingError
    case notPaired
    /// The chosen match is no longer in the schedule.
    case matchNotFound(String)

    var errorDescription: String? {
        switch self {
        case .invalidResponse: return "Ogiltigt svar från servern"
        case .serverError(let code, let message): return message ?? "Serverfel: \(code)"
        case .restreamerNotReady(let message): return message
        case .decodingError: return "Kunde inte tolka svaret"
        case .notPaired: return "Kameran är inte längre kopplad till klubben."
        case .matchNotFound(let message): return message
        }
    }
}

/// Why the broadcast is paused. Only a period break starts a new period.
enum PauseType: String, Codable {
    case period, timeout

    /// What the club's sport calls this break.
    func label(in sport: SportProfile) -> String {
        switch self {
        case .period: return sport.periodBreakLabel
        case .timeout: return sport.timeoutLabel
        }
    }
}

final class APIService {
    static let shared = APIService()

    /// The club this camera is paired with.
    ///
    /// Read on every request rather than captured once: a camera can be
    /// unpaired and paired with a different club without restarting the app,
    /// and nothing about any club is compiled in.
    private var baseURL: String { PairingStore.shared.credentials?.apiUrl ?? "" }

    private var deviceToken: String { PairingStore.shared.credentials?.token ?? "" }

    private let deviceId: String = {
        let key = "courtside_device_id"
        if let existing = UserDefaults.standard.string(forKey: key) {
            return existing
        }
        let id = UUID().uuidString
        UserDefaults.standard.set(id, forKey: key)
        return id
    }()

    private init() {}

    /// Performs a request and notices when the club no longer knows this camera.
    ///
    /// Only the backend's own "not_paired" answer counts. Any other 401 —
    /// a viewer PIN, an old platform wanting the API key — says nothing about
    /// the pairing, and unpairing on it would strand a working camera.
    private func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        var request = request
        request.setValue(AppVersion.release, forHTTPHeaderField: AppVersion.header)
        let (data, response) = try await URLSession.shared.data(for: request)
        guard let http = response as? HTTPURLResponse else {
            throw APIError.invalidResponse
        }
        if http.statusCode == 401,
           (try? JSONDecoder().decode(APIErrorResponse.self, from: data))?.error == "not_paired" {
            await Pairing.shared.lost()
            throw APIError.notPaired
        }
        return (data, http)
    }

    func createStream(name: String, opponent: String = "", team: String = "", matchId: String? = nil) async throws -> StreamInfo {
        let url = URL(string: "\(baseURL)/api/streams")!
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(deviceToken, forHTTPHeaderField: "X-Device-Token")
        var body: [String: String] = ["name": name, "deviceId": deviceId]
        if !opponent.isEmpty { body["opponent"] = opponent }
        if !team.isEmpty { body["team"] = team }
        if let matchId { body["matchId"] = matchId }
        request.httpBody = try JSONEncoder().encode(body)

        let (data, http) = try await send(request)
        guard (200...299).contains(http.statusCode) else {
            // Try to parse structured error from backend
            if let errorResponse = try? JSONDecoder().decode(APIErrorResponse.self, from: data) {
                if errorResponse.error == "restreamer_not_ready" {
                    throw APIError.restreamerNotReady(errorResponse.message ?? "Restreamer är inte redo")
                }
                if errorResponse.error == "match_not_found" {
                    throw APIError.matchNotFound(errorResponse.message ?? "Matchen finns inte längre i schemat.")
                }
                throw APIError.serverError(http.statusCode, errorResponse.message)
            }
            throw APIError.serverError(http.statusCode, nil)
        }

        guard let stream = try? JSONDecoder().decode(StreamInfo.self, from: data) else {
            throw APIError.decodingError
        }
        return stream
    }

    func deleteStream(id: String) async throws {
        let url = URL(string: "\(baseURL)/api/streams/\(id)")!
        var request = URLRequest(url: url)
        request.httpMethod = "DELETE"
        request.setValue(deviceToken, forHTTPHeaderField: "X-Device-Token")

        let (data, http) = try await send(request)
        guard (200...299).contains(http.statusCode) else {
            if let errorResponse = try? JSONDecoder().decode(APIErrorResponse.self, from: data) {
                throw APIError.serverError(http.statusCode, errorResponse.message)
            }
            throw APIError.serverError(http.statusCode, nil)
        }
    }

    // MARK: - Schedule

    /// The scheduled matches on one day, or nil when the platform has no
    /// schedule (before ABL-048) or cannot be reached.
    func fetchMatches(on day: String) async -> [ScheduledMatch]? {
        var components = URLComponents(string: "\(baseURL)/api/matches")
        components?.queryItems = [
            URLQueryItem(name: "from", value: day),
            URLQueryItem(name: "to", value: day)
        ]
        guard let url = components?.url else { return nil }
        var request = URLRequest(url: url, timeoutInterval: 5)
        request.setValue(deviceToken, forHTTPHeaderField: "X-Device-Token")
        guard let (data, http) = try? await send(request), http.statusCode == 200,
              let list = try? JSONDecoder().decode([Lossy<ScheduledMatch>].self, from: data)
        else { return nil }
        return list.compactMap(\.value)
    }

    // MARK: - Match result

    /// Reports how the match finished: the own team's score first, then the opponent's.
    func setResult(streamId: String, home: Int, away: Int) async throws {
        let url = URL(string: "\(baseURL)/api/vod/\(streamId)/result")!
        var request = URLRequest(url: url, timeoutInterval: 15)
        request.httpMethod = "PUT"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(deviceToken, forHTTPHeaderField: "X-Device-Token")
        request.httpBody = try JSONEncoder().encode(["home": home, "away": away])

        let (data, http) = try await send(request)
        guard (200...299).contains(http.statusCode) else {
            let message = (try? JSONDecoder().decode(APIErrorResponse.self, from: data))?.message
            throw APIError.serverError(http.statusCode, message)
        }
    }

    // MARK: - Pause / Resume

    struct PauseResponse: Decodable {
        let status: String
        let pausedAt: String
        /// Missing from backends older than pause types.
        let pauseType: String?
    }

    func pauseStream(id: String, type: PauseType) async throws -> PauseResponse {
        let url = URL(string: "\(baseURL)/api/streams/\(id)/pause")!
        var request = URLRequest(url: url)
        request.httpMethod = "PATCH"
        request.setValue(deviceToken, forHTTPHeaderField: "X-Device-Token")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(["type": type.rawValue])

        let (data, http) = try await send(request)
        guard (200...299).contains(http.statusCode) else {
            if let errorResponse = try? JSONDecoder().decode(APIErrorResponse.self, from: data) {
                throw APIError.serverError(http.statusCode, errorResponse.message)
            }
            throw APIError.serverError(http.statusCode, nil)
        }

        guard let result = try? JSONDecoder().decode(PauseResponse.self, from: data) else {
            throw APIError.decodingError
        }
        return result
    }

    struct ResumeResponse: Decodable {
        let status: String
        let rtmpUrl: String
        let partNumber: Int
    }

    func resumeStream(id: String) async throws -> ResumeResponse {
        let url = URL(string: "\(baseURL)/api/streams/\(id)/resume")!
        var request = URLRequest(url: url)
        request.httpMethod = "PATCH"
        request.setValue(deviceToken, forHTTPHeaderField: "X-Device-Token")

        let (data, http) = try await send(request)
        guard (200...299).contains(http.statusCode) else {
            if let errorResponse = try? JSONDecoder().decode(APIErrorResponse.self, from: data) {
                if errorResponse.error == "restreamer_not_ready" {
                    throw APIError.restreamerNotReady(errorResponse.message ?? "Restreamer är inte redo")
                }
                throw APIError.serverError(http.statusCode, errorResponse.message)
            }
            throw APIError.serverError(http.statusCode, nil)
        }

        guard let result = try? JSONDecoder().decode(ResumeResponse.self, from: data) else {
            throw APIError.decodingError
        }
        return result
    }

    func getStream(id: String) async throws -> StreamStatus {
        let url = URL(string: "\(baseURL)/api/streams/\(id)")!
        var request = URLRequest(url: url)
        request.setValue(deviceToken, forHTTPHeaderField: "X-Device-Token")
        let (data, http) = try await send(request)
        guard (200...299).contains(http.statusCode) else {
            if let errorResponse = try? JSONDecoder().decode(APIErrorResponse.self, from: data) {
                throw APIError.serverError(http.statusCode, errorResponse.message)
            }
            throw APIError.serverError(http.statusCode, nil)
        }

        guard let status = try? JSONDecoder().decode(StreamStatus.self, from: data) else {
            throw APIError.decodingError
        }
        return status
    }

    func sendViewerHeartbeat(streamId: String) async {
        guard let url = URL(string: "\(baseURL)/api/streams/\(streamId)/view") else { return }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        _ = try? await URLSession.shared.data(for: request)
    }

    // MARK: - Highlight Clips

    struct ClipResponse: Decodable {
        let id: String
        /// Optional: a clip saved in the guest space has no HLS playlist, and
        /// platform 0.7.0 leaves both out of that answer.
        let streamId: String?
        let hlsUrl: String?
        let durationSeconds: Double
        let createdAt: String
        let label: String?
        /// "own" or "opponent". Missing on platforms without guest spaces.
        let team: String?
        /// The opponent's name, for a clip saved in the guest space.
        let teamName: String?
    }

    /// Whose highlight a clip is. Only sent to platforms that support guest spaces.
    enum ClipTeam: String, Codable {
        case own
        case opponent
    }

    /// `timestamp` is when the star was pressed, not when the team was chosen.
    /// Without `team` the clip is the club's own, as on older platforms.
    func createClip(streamId: String, timestamp: String, label: String? = nil, team: ClipTeam? = nil) async throws -> ClipResponse {
        let url = URL(string: "\(baseURL)/api/streams/\(streamId)/clip")!
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(deviceToken, forHTTPHeaderField: "X-Device-Token")
        var body: [String: String] = ["timestamp": timestamp]
        if let label { body["label"] = label }
        if let team { body["team"] = team.rawValue }
        request.httpBody = try JSONEncoder().encode(body)

        let (data, http) = try await send(request)
        guard (200...299).contains(http.statusCode) else {
            if let errorResponse = try? JSONDecoder().decode(APIErrorResponse.self, from: data) {
                throw APIError.serverError(http.statusCode, errorResponse.message)
            }
            throw APIError.serverError(http.statusCode, nil)
        }

        guard let result = try? JSONDecoder().decode(ClipResponse.self, from: data) else {
            throw APIError.decodingError
        }
        return result
    }

    // MARK: - Broadcast State

    struct BroadcastStateResponse: Decodable {
        let status: String
        let message: String?
        let updatedAt: String
    }

    /// `matchId` ties an "upcoming" announcement to the scheduled match; older platforms ignore it.
    func setBroadcastState(status: String, message: String? = nil, matchId: String? = nil) async throws -> BroadcastStateResponse {
        let url = URL(string: "\(baseURL)/api/broadcast")!
        var request = URLRequest(url: url)
        request.httpMethod = "PATCH"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(deviceToken, forHTTPHeaderField: "X-Device-Token")
        var body: [String: String] = ["status": status]
        if let message { body["message"] = message }
        if let matchId { body["matchId"] = matchId }
        request.httpBody = try JSONEncoder().encode(body)

        let (data, http) = try await send(request)
        guard (200...299).contains(http.statusCode) else {
            if let errorResponse = try? JSONDecoder().decode(APIErrorResponse.self, from: data) {
                throw APIError.serverError(http.statusCode, errorResponse.message)
            }
            throw APIError.serverError(http.statusCode, nil)
        }

        guard let result = try? JSONDecoder().decode(BroadcastStateResponse.self, from: data) else {
            throw APIError.decodingError
        }
        return result
    }

    // MARK: - System Health Checks

    struct Health: Decodable {
        /// Missing before v0.2.0.
        let version: String?
        /// Optional capabilities, such as "guest-spaces". Missing on older platforms.
        let features: [String]?
    }

    /// The installation's health, or nil when it cannot be reached.
    func checkBackendHealth() async -> Health? {
        guard let url = URL(string: "\(baseURL)/health") else { return nil }
        let request = URLRequest(url: url, timeoutInterval: 5)
        guard let (data, response) = try? await URLSession.shared.data(for: request),
              let http = response as? HTTPURLResponse, http.statusCode == 200
        else { return nil }
        return (try? JSONDecoder().decode(Health.self, from: data)) ?? Health(version: nil, features: nil)
    }

    /// The club's public manifest: name, colour, logo and sport terminology.
    func fetchClub() async -> ClubManifest? {
        guard let url = URL(string: "\(baseURL)/api/club") else { return nil }
        let request = URLRequest(url: url, timeoutInterval: 5)
        guard let (data, response) = try? await URLSession.shared.data(for: request),
              let http = response as? HTTPURLResponse, http.statusCode == 200
        else { return nil }
        return try? JSONDecoder().decode(ClubManifest.self, from: data)
    }

    struct RestreamerStatus: Decodable {
        let state: String
        /// Seconds until the backend shuts an idle Restreamer down; nil when
        /// someone is streaming, or on a platform too old to say.
        let shutdownInSeconds: Int?
    }

    func checkRestreamerStatus() async -> RestreamerStatus? {
        guard let url = URL(string: "\(baseURL)/api/restreamer/status") else { return nil }
        var request = URLRequest(url: url, timeoutInterval: 5)
        request.setValue(deviceToken, forHTTPHeaderField: "X-Device-Token")
        guard let (data, http) = try? await send(request), http.statusCode == 200 else { return nil }
        return try? JSONDecoder().decode(RestreamerStatus.self, from: data)
    }

    struct RestreamerStartResponse: Decodable {
        let state: String
        let message: String?
    }

    /// Triggers Restreamer start on the backend (non-blocking).
    /// Returns the state and a Swedish status message.
    func startRestreamer() async -> RestreamerStartResponse? {
        guard let url = URL(string: "\(baseURL)/api/restreamer/start") else { return nil }
        var request = URLRequest(url: url, timeoutInterval: 10)
        request.httpMethod = "POST"
        request.setValue(deviceToken, forHTTPHeaderField: "X-Device-Token")
        guard let (data, http) = try? await send(request), http.statusCode == 200 else { return nil }
        return try? JSONDecoder().decode(RestreamerStartResponse.self, from: data)
    }

    enum RestreamerStopResult {
        case stopped
        /// The backend kept it running, and says why: someone is streaming.
        case refused(String)
        case failed
    }

    private struct RestreamerStopRefusal: Decodable {
        let message: String?
    }

    /// Waits for the backend to remove the instance at OSC, which can take
    /// well over ten seconds.
    func stopRestreamer() async -> RestreamerStopResult {
        guard let url = URL(string: "\(baseURL)/api/restreamer/stop") else { return .failed }
        var request = URLRequest(url: url, timeoutInterval: 60)
        request.httpMethod = "DELETE"
        request.setValue(deviceToken, forHTTPHeaderField: "X-Device-Token")
        guard let (data, http) = try? await send(request) else { return .failed }
        if (200...299).contains(http.statusCode) { return .stopped }
        if http.statusCode == 409 {
            let refusal = try? JSONDecoder().decode(RestreamerStopRefusal.self, from: data)
            return .refused(refusal?.message ?? "Sändningsmotorn används och kan inte stängas av just nu.")
        }
        return .failed
    }

    /// Revoke this camera's own token. Best effort: unpairing goes ahead locally either way.
    func revokeOwnToken() async {
        guard let url = URL(string: "\(baseURL)/api/devices/self") else { return }
        var request = URLRequest(url: url, timeoutInterval: 5)
        request.httpMethod = "DELETE"
        request.setValue(deviceToken, forHTTPHeaderField: "X-Device-Token")
        _ = try? await URLSession.shared.data(for: request)
    }

    /// Whether the viewers' page answers.
    func checkWebsiteHealth(url: URL?) async -> Bool {
        guard let url else { return false }
        var request = URLRequest(url: url, timeoutInterval: 5)
        request.httpMethod = "HEAD"
        guard let (_, response) = try? await URLSession.shared.data(for: request) else { return false }
        guard let http = response as? HTTPURLResponse else { return false }
        return (200...399).contains(http.statusCode)
    }
}
