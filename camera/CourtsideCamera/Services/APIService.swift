import Foundation

/// Structured error response from the backend
struct APIErrorResponse: Decodable {
    let error: String
    let message: String?
}

/// What the platform says no to about a recording. The code tells what to do next.
struct RecordingRefusal: LocalizedError, Equatable {
    let status: Int
    let code: String
    let message: String?

    /// Another pairing sent it first, also when that was this phone.
    var isSomebodyElses: Bool { code == "not_yours" }
    /// Nothing is to be uploaded now: the status says what is going on.
    var isNotWaiting: Bool { code == "not_waiting" }
    /// The manifest the platform has is from before the match was over.
    var isNotFinal: Bool { code == "not_final" }
    /// The camera has too many recordings under way. Passes as they are done.
    var isTooMany: Bool { code == "too_many" }

    /// What the photographer is told. Nil for what passes by itself: errors on
    /// the platform, and its limit on requests.
    var errorDescription: String? {
        if status >= 500 || status == 408 || (status == 429 && !isTooMany) { return nil }
        return message ?? "Klubbens plattform tar inte emot inspelningen (\(status))."
    }
}

enum APIError: LocalizedError {
    case invalidResponse
    case serverError(Int, String?)
    case restreamerNotReady(String)
    case decodingError
    case notPaired
    /// The chosen match is no longer in the schedule.
    case matchNotFound(String)
    /// What is to be sent belongs to a club this camera is not paired with.
    case otherClub

    var errorDescription: String? {
        switch self {
        case .invalidResponse: return "Ogiltigt svar från servern"
        case .serverError(let code, let message): return message ?? "Serverfel: \(code)"
        case .restreamerNotReady(let message): return message
        case .decodingError: return "Kunde inte tolka svaret"
        case .notPaired: return "Kameran är inte längre kopplad till klubben."
        case .matchNotFound(let message): return message
        case .otherClub: return "Kameran är kopplad till en annan klubb."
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
    private var baseURL: String { credentials()?.apiUrl ?? "" }

    private var deviceToken: String { credentials()?.token ?? "" }

    private let credentials: () -> PairingCredentials?
    private let session: URLSession

    private let deviceId: String = {
        let key = "courtside_device_id"
        if let existing = UserDefaults.standard.string(forKey: key) {
            return existing
        }
        let id = UUID().uuidString
        UserDefaults.standard.set(id, forKey: key)
        return id
    }()

    /// Tests give their own club and server.
    init(
        session: URLSession = .shared,
        credentials: @escaping () -> PairingCredentials? = { PairingStore.shared.credentials }
    ) {
        self.session = session
        self.credentials = credentials
    }

    /// The club requests go to, or nil when the camera is not paired.
    var apiUrl: String? { credentials()?.apiUrl }

    /// Performs a request and notices when the club no longer knows this camera.
    ///
    /// Only the backend's own "not_paired" answer counts. Any other 401 —
    /// a viewer PIN, an old platform wanting the API key — says nothing about
    /// the pairing, and unpairing on it would strand a working camera.
    private func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        var request = request
        request.setValue(AppVersion.release, forHTTPHeaderField: AppVersion.header)
        let (data, response) = try await session.data(for: request)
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

    /// A request whose every answer the caller reads itself.
    ///
    /// `apiUrl` is the club the content belongs to. What was filmed for one club
    /// is never sent to another, even if the camera has been paired again since.
    func call(
        _ method: String, _ path: String, body: Data? = nil, to apiUrl: String, timeout: TimeInterval = 15
    ) async throws -> (data: Data, status: Int) {
        guard let current = credentials() else { throw APIError.notPaired }
        guard current.apiUrl == apiUrl else { throw APIError.otherClub }
        guard let url = URL(string: apiUrl + path) else { throw APIError.invalidResponse }
        var request = URLRequest(url: url, timeoutInterval: timeout)
        request.httpMethod = method
        request.setValue(current.token, forHTTPHeaderField: "X-Device-Token")
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = body
        }
        let (data, http) = try await send(request)
        return (data, http.statusCode)
    }

    static func refusal(_ data: Data, _ status: Int) -> APIError {
        .serverError(status, (try? JSONDecoder().decode(APIErrorResponse.self, from: data))?.message)
    }

    /// `resumeStreamId` is the stream to go back to after a crash (#262). A
    /// platform from before "match-resume" ignores it.
    func createStream(
        name: String, opponent: String = "", team: String = "", matchId: String? = nil, resumeStreamId: String? = nil,
        graphics: CameraGraphicsStart? = nil
    ) async throws -> StreamInfo {
        let url = URL(string: "\(baseURL)/api/streams")!
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(deviceToken, forHTTPHeaderField: "X-Device-Token")
        var body: [String: Any] = ["name": name, "deviceId": deviceId]
        if !opponent.isEmpty { body["opponent"] = opponent }
        if !team.isEmpty { body["team"] = team }
        if let matchId { body["matchId"] = matchId }
        if let resumeStreamId { body["resumeStreamId"] = resumeStreamId }
        if let graphics {
            body["cameraGraphics"] = true
            if let theme = graphics.theme, !theme.isEmpty { body["cameraTheme"] = theme }
        }
        request.httpBody = try JSONSerialization.data(withJSONObject: body)

        var (data, http) = try await send(request)
        if graphics != nil, let refusal = try? JSONDecoder().decode(APIErrorResponse.self, from: data) {
            if http.statusCode == 400, refusal.error == "invalid_theme", body.removeValue(forKey: "cameraTheme") != nil {
                request.httpBody = try JSONSerialization.data(withJSONObject: body)
                (data, http) = try await send(request)
            } else if http.statusCode == 503, refusal.error == "graphics_unavailable" {
                body.removeValue(forKey: "cameraGraphics")
                body.removeValue(forKey: "cameraTheme")
                request.httpBody = try JSONSerialization.data(withJSONObject: body)
                (data, http) = try await send(request)
            }
        }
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

    func cameraGraphic(_ event: CameraGraphicEvent, streamId: String, club: String) async throws -> CameraGraphicAcknowledgement {
        let response = try await call("POST", "/api/streams/\(streamId)/ograf/events",
                                      body: JSONEncoder().encode(event), to: club, timeout: 5)
        guard (200...299).contains(response.status) else { throw Self.refusal(response.data, response.status) }
        return try JSONDecoder().decode(CameraGraphicAcknowledgement.self, from: response.data)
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
        await fetchMatches(from: day, to: day)
    }

    func fetchMatches(from: String, to: String) async -> [ScheduledMatch]? {
        var components = URLComponents(string: "\(baseURL)/api/matches")
        components?.queryItems = [
            URLQueryItem(name: "from", value: from),
            URLQueryItem(name: "to", value: to)
        ]
        guard let url = components?.url else { return nil }
        var request = URLRequest(url: url, timeoutInterval: 5)
        request.setValue(deviceToken, forHTTPHeaderField: "X-Device-Token")
        guard let (data, http) = try? await send(request), http.statusCode == 200,
              let list = try? JSONDecoder().decode([Lossy<ScheduledMatch>].self, from: data)
        else { return nil }
        return list.compactMap(\.value)
    }

    /// Tells viewers that the match is filmed and put up afterwards (#300).
    /// Returns the match it was set on.
    @discardableResult
    func setRecordingOnly(
        _ on: Bool, matchId: String?, team: String, opponent: String,
        recordingId: String?, matchDate: String, to apiUrl: String
    ) async throws -> String? {
        struct Body: Encodable {
            let on: Bool
            let matchId: String?
            let team: String?
            let opponent: String?
            let recordingId: String?
            let matchDate: String
        }
        struct Answer: Decodable { let matchId: String? }
        let body = try JSONEncoder().encode(Body(
            on: on, matchId: matchId, team: team.isEmpty ? nil : team, opponent: opponent.isEmpty ? nil : opponent,
            recordingId: recordingId, matchDate: matchDate
        ))
        let (data, status) = try await call("PUT", "/api/broadcast/recording-only", body: body, to: apiUrl)
        guard (200...299).contains(status) else { throw Self.refusal(data, status) }
        return (try? JSONDecoder().decode(Answer.self, from: data))?.matchId
    }

    // MARK: - Recordings (#285–#288)

    /// Sends the list of what a recording holds. Safe to repeat.
    func announce(_ manifest: RecordingManifest, to apiUrl: String) async throws -> RecordingStatus {
        var manifest = manifest
        manifest.sentAt = Date()
        let body = try RecordingManifest.encoder.encode(manifest)
        let (data, status) = try await call("POST", "/api/recordings", body: body, to: apiUrl, timeout: 30)
        return try Self.recordingStatus(data, status)
    }

    func recordingStatus(_ id: String, at apiUrl: String) async throws -> RecordingStatus {
        let (data, status) = try await call("GET", "/api/recordings/\(id)", to: apiUrl)
        return try Self.recordingStatus(data, status)
    }

    struct UploadURLs: Decodable {
        let contentType: String
        let urls: [String: URL]
    }

    /// Where to upload files, at most `maxUploadURLs` at a time. They last 24 hours.
    func uploadURLs(for files: [String], of id: String, at apiUrl: String) async throws -> UploadURLs {
        let body = try JSONEncoder().encode(["files": files])
        let (data, status) = try await call("POST", "/api/recordings/\(id)/upload-urls", body: body, to: apiUrl, timeout: 30)
        guard (200...299).contains(status) else { throw Self.recordingRefusal(data, status) }
        guard let urls = try? JSONDecoder().decode(UploadURLs.self, from: data) else { throw APIError.decodingError }
        return urls
    }

    static let maxUploadURLs = 200

    enum UploadScope: String { case clips, all }

    /// Says that what `scope` covers is uploaded. `complete` is false when the
    /// platform misses something; the status then says what.
    func complete(_ scope: UploadScope, of id: String, at apiUrl: String) async throws -> (complete: Bool, status: RecordingStatus) {
        let body = try JSONEncoder().encode(["scope": scope.rawValue])
        let (data, status) = try await call("POST", "/api/recordings/\(id)/complete", body: body, to: apiUrl, timeout: 30)
        if status == 409, let answer = try? RecordingManifest.decoder.decode(RecordingStatus.self, from: data) {
            return (false, answer)
        }
        return (true, try Self.recordingStatus(data, status))
    }

    private static func recordingRefusal(_ data: Data, _ status: Int) -> RecordingRefusal {
        let answer = try? JSONDecoder().decode(APIErrorResponse.self, from: data)
        return RecordingRefusal(status: status, code: answer?.error ?? "", message: answer?.message)
    }

    private static func recordingStatus(_ data: Data, _ status: Int) throws -> RecordingStatus {
        guard (200...299).contains(status) else { throw recordingRefusal(data, status) }
        guard let answer = try? RecordingManifest.decoder.decode(RecordingStatus.self, from: data) else {
            throw APIError.decodingError
        }
        return answer
    }

    // MARK: - This camera

    /// What the club's admin has decided about this camera. Nil when the
    /// platform does not say (before #282) or cannot be reached.
    func fetchOwnDevice() async -> (allowCopies: Bool, name: String?)? {
        struct Answer: Decodable { let name: String?; let allowCopies: Bool? }
        guard let apiUrl,
              let (data, status) = try? await call("GET", "/api/devices/self", to: apiUrl, timeout: 5), status == 200,
              let answer = try? JSONDecoder().decode(Answer.self, from: data)
        else { return nil }
        return (answer.allowCopies ?? false, answer.name)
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
        _ = try? await session.data(for: request)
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
        guard let (data, response) = try? await session.data(for: request),
              let http = response as? HTTPURLResponse, http.statusCode == 200
        else { return nil }
        return (try? JSONDecoder().decode(Health.self, from: data)) ?? Health(version: nil, features: nil)
    }

    /// The club's public manifest: name, colour, logo and sport terminology.
    func fetchClub() async -> ClubManifest? {
        guard let url = URL(string: "\(baseURL)/api/club") else { return nil }
        let request = URLRequest(url: url, timeoutInterval: 5)
        guard let (data, response) = try? await session.data(for: request),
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
        _ = try? await session.data(for: request)
    }

    /// Whether the viewers' page answers.
    func checkWebsiteHealth(url: URL?) async -> Bool {
        guard let url else { return false }
        var request = URLRequest(url: url, timeoutInterval: 5)
        request.httpMethod = "HEAD"
        guard let (_, response) = try? await session.data(for: request) else { return false }
        guard let http = response as? HTTPURLResponse else { return false }
        return (200...399).contains(http.statusCode)
    }
}
