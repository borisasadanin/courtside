import Foundation

/// What the photographer did, on its way to the platform (#268).
///
/// Everything is written to disk before it is sent, and sent in order, so a star
/// pressed without a network arrives when there is one, also after a restart.
///
/// Each stream is a queue of its own: a match from yesterday that the platform
/// has trouble with never holds up the one being filmed now.
@MainActor
final class EventOutbox: ObservableObject {
    static let shared = EventOutbox()

    struct Item: Codable, Identifiable, Equatable {
        enum Action: Codable, Equatable {
            /// `id` is the clip's `clientId`.
            case clip(team: APIService.ClipTeam?, label: String?)
            case pause(PauseType)
            case resume
            case result(home: Int, away: Int)
            case stop
        }

        let id: String
        let streamId: String
        let apiUrl: String
        let at: Date
        let action: Action
        var joinId: String?
        var graphic: CameraGraphicEvent? = nil
    }

    /// How an item went. `queued`: no network now, it is sent later by itself.
    enum Outcome: Equatable {
        case sent(clipTeamName: String?)
        case pending
        case queued
        case refused(message: String)
    }

    /// Items not yet sent, oldest first.
    @Published private(set) var items: [Item] = []

    /// After this an item has nobody waiting for it: the match is long over.
    static let maxAge: TimeInterval = 14 * 24 * 3600
    /// A highlight knows its own time, so after this many errors inside the
    /// platform it lets what comes after it past, and is tried again later.
    static let clipTriesBeforePassing = 3

    private struct Lane: Hashable {
        let apiUrl: String
        let streamId: String
    }

    private let file: URL
    private let api: APIService
    private let match: MatchInProgress
    private let keepsItems: @MainActor () -> Bool
    /// False until the file has been read. It cannot be before the phone has
    /// been unlocked after a restart, and must not be written over then.
    private var isLoaded = false
    private var running: [Lane: Task<Bool, Never>] = [:]
    /// Items somebody is waiting for the outcome of.
    private var awaited: Set<String> = []
    private var outcomes: [String: Outcome] = [:]
    private var failures: [String: Int] = [:]
    /// Items whose request is on its way.
    private var sending: Set<String> = []
    /// Number of unanswered starts which may reclaim each queued stop.
    private var held: [String: Int] = [:]
    private var rtmpUrls: [String: String] = [:]
    private var retry: Task<Void, Never>?
    private var retryDelay: TimeInterval = 5

    /// `keepsItems`: whether the platform can take an item late. If not, an
    /// item is tried once, as before there was an outbox.
    init(
        file: URL? = nil,
        api: APIService = .shared,
        match: MatchInProgress? = nil,
        keepsItems: @escaping @MainActor () -> Bool = { Club.shared.supportsLateClips }
    ) {
        self.file = file ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("outbox.json")
        self.api = api
        self.match = match ?? .shared
        self.keepsItems = keepsItems
        load()
    }

    /// Keep an item and try to send it now, after everything before it.
    func send(
        _ action: Item.Action, streamId: String, joinId: String? = nil, id: String = UUID().uuidString.lowercased(), at: Date = Date(),
        graphic: CameraGraphicEvent? = nil
    ) async -> Outcome {
        await enqueue(action, streamId: streamId, joinId: joinId, id: id, at: at, graphic: graphic).value
    }

    /// Persist the press synchronously so pausing RTMP never waits for an HTTP response.
    func enqueue(
        _ action: Item.Action, streamId: String, joinId: String? = nil, id: String = UUID().uuidString.lowercased(), at: Date = Date(),
        graphic: CameraGraphicEvent? = nil
    ) -> Task<Outcome, Never> {
        guard let apiUrl = api.apiUrl else {
            return Task { .refused(message: APIError.notPaired.localizedDescription) }
        }
        noteMatch(action, streamId: streamId, joinId: joinId)
        load()
        let item = Item(id: id, streamId: streamId, apiUrl: apiUrl, at: at, action: action, joinId: joinId, graphic: graphic)
        guard keepsItems() else { return Task { await sendOnce(item) } }

        if !items.contains(where: { $0.id == id }) {
            items.append(item)
            save()
        }
        awaited.insert(id)
        return Task {
            _ = await run(Lane(apiUrl: apiUrl, streamId: streamId))
            awaited.remove(id)
            return outcomes.removeValue(forKey: id) ?? .queued
        }
    }

    /// Send what is waiting, in order. Returns whether everything went.
    /// Call before reconnecting a broadcast.
    @discardableResult
    func flush() async -> Bool {
        load()
        dropOld()
        guard let apiUrl = api.apiUrl else { return items.isEmpty }
        let lanes = Set(items.filter { $0.apiUrl == apiUrl }.map { Lane(apiUrl: $0.apiUrl, streamId: $0.streamId) })
        let runs = lanes.map { lane in Task { await run(lane) } }
        var all = true
        for run in runs where await !run.value { all = false }
        return all
    }

    /// A new start may return the very broadcast a stop was meant for.
    /// Suspend delivery, keeping each press on disk even if the app exits (#318).
    func holdStops() -> Set<String> {
        load()
        let ids = Set(items.filter {
            $0.apiUrl == api.apiUrl && $0.action == .stop && !sending.contains($0.id)
        }.map(\.id))
        for id in ids { held[id, default: 0] += 1 }
        return ids
    }

    func releaseStops(_ ids: Set<String>, reclaimed streamId: String?) {
        guard !ids.isEmpty else { return }
        for id in ids {
            let count = (held[id] ?? 1) - 1
            held[id] = count > 0 ? count : nil
        }
        let before = items.count
        items.removeAll { ids.contains($0.id) && $0.streamId == streamId }
        if items.count != before { save() }
        if items.contains(where: { ids.contains($0.id) && held[$0.id] == nil }) {
            Task { await flush() }
        }
    }

    /// Where to send the picture after a `resume` the platform has answered. Nil
    /// when it has not: the address the broadcast started with is then still right.
    func rtmpUrl(for streamId: String) -> String? { rtmpUrls[streamId] }

    // MARK: - Sending

    private func run(_ lane: Lane) async -> Bool {
        if let already = running[lane] { return await already.value }
        let task = Task { await drain(lane) }
        running[lane] = task
        return await task.value
    }

    /// Sends a stream's items one by one until none is left or one has to wait.
    ///
    /// Looks at `items` afresh every time, so what is added meanwhile is taken
    /// along. Nothing is awaited between the last look and leaving `running`.
    private func drain(_ lane: Lane) async -> Bool {
        var passed: Set<String> = []
        defer {
            running[lane] = nil
            scheduleRetry()
        }
        while let item = items.first(where: {
            $0.apiUrl == lane.apiUrl && $0.streamId == lane.streamId && !passed.contains($0.id)
        }) {
            guard held[item.id] == nil else { return false }
            sending.insert(item.id)
            let outcome = await attempt(item)
            sending.remove(item.id)
            switch outcome {
            case .done(let outcome):
                if awaited.contains(item.id) { outcomes[item.id] = outcome }
                failures[item.id] = nil
                items.removeAll { $0.id == item.id }
                save()
                retryDelay = 5
            case .later(let platformFailed):
                if case .clip = item.action, platformFailed {
                    failures[item.id, default: 0] += 1
                    if failures[item.id, default: 0] >= Self.clipTriesBeforePassing {
                        passed.insert(item.id)
                        continue
                    }
                }
                return false
            }
        }
        return passed.isEmpty
    }

    private enum Attempt {
        case done(Outcome)
        /// Wait and try again. `platformFailed`: it answered, but with an error of its own.
        case later(platformFailed: Bool)
    }

    private func attempt(_ item: Item) async -> Attempt {
        let data: Data
        let status: Int
        do {
            (data, status) = try await request(item)
        } catch {
            return .later(platformFailed: false)
        }

        struct Clip: Decodable { let teamName: String? }
        switch status {
        case 202:
            return .done(.pending)
        case 200...299:
            if case .resume = item.action,
               let answer = try? JSONDecoder().decode(APIService.ResumeResponse.self, from: data) {
                rtmpUrls[item.streamId] = answer.rtmpUrl
            }
            return .done(.sent(clipTeamName: (try? JSONDecoder().decode(Clip.self, from: data))?.teamName))
        case 400...499:
            let code = (try? JSONDecoder().decode(APIErrorResponse.self, from: data))?.error
            // "too_fast": another press was less than five seconds from this one.
            // That is counted between presses, so it never becomes true later.
            if status == 401 || status == 408 || (status == 429 && code != "too_fast") {
                return .later(platformFailed: status == 429)
            }
            if status == 409, code == "restreamer_not_ready", !isStopped(after: item) {
                return .later(platformFailed: false)
            }
            // Already so: the answer to the first try was lost on the way.
            switch item.action {
            case .pause where code == "already_paused", .resume where code == "not_paused", .stop:
                return .done(.sent(clipTeamName: nil))
            default:
                return .done(.refused(message: APIService.refusal(data, status).localizedDescription))
            }
        default:
            return .later(platformFailed: true)
        }
    }

    private func request(_ item: Item) async throws -> (data: Data, status: Int) {
        struct Body: Encodable {
            var clientId: String?, timestamp: String?, at: String?
            var team: String?, label: String?, type: String?
            var home: Int?, away: Int?
            var joinId: String?
            var graphic: CameraGraphicEvent?
        }
        let at = RecordingManifest.timestamp(item.at)
        let method: String, path: String
        var body: Body?
        // The platform makes the clip before it answers.
        var timeout: TimeInterval = 15
        switch item.action {
        case .clip(let team, let label):
            (method, path) = ("POST", "/api/streams/\(item.streamId)/clip")
            body = Body(clientId: item.id, timestamp: at, team: team?.rawValue, label: label)
            timeout = 30
        case .pause(let type):
            (method, path) = ("PATCH", "/api/streams/\(item.streamId)/pause")
            body = Body(at: at, type: type.rawValue, joinId: item.joinId)
        case .resume:
            (method, path) = ("PATCH", "/api/streams/\(item.streamId)/resume")
            body = Body(at: at, joinId: item.joinId)
        case .result(let home, let away):
            (method, path) = ("PUT", "/api/vod/\(item.streamId)/result")
            body = Body(at: at, home: home, away: away)
        case .stop:
            // The platform leaves a broadcast that has been started or gone back to
            // since this was pressed. One from before this ignores `at`.
            (method, path) = ("DELETE", "/api/streams/\(item.streamId)")
            body = Body(at: at, joinId: item.joinId, graphic: item.graphic)
        }
        return try await api.call(
            method, path, body: body.map { try JSONEncoder().encode($0) }, to: item.apiUrl, timeout: timeout
        )
    }

    /// Whether the match was stopped later on. A resume then has nothing to wait
    /// for: asking again would only start the sändningsmotor for a match that is over.
    private func isStopped(after item: Item) -> Bool {
        guard let i = items.firstIndex(where: { $0.id == item.id }) else { return false }
        return items[i...].contains { $0.streamId == item.streamId && $0.apiUrl == item.apiUrl && $0.action == .stop }
    }

    /// For a platform that cannot take an item late: now or not at all.
    private func sendOnce(_ item: Item) async -> Outcome {
        do {
            let (data, status) = try await request(item)
            struct Clip: Decodable { let teamName: String? }
            guard (200...299).contains(status) else {
                return .refused(message: APIService.refusal(data, status).localizedDescription)
            }
            if case .resume = item.action,
               let answer = try? JSONDecoder().decode(APIService.ResumeResponse.self, from: data) {
                rtmpUrls[item.streamId] = answer.rtmpUrl
            }
            return .sent(clipTeamName: (try? JSONDecoder().decode(Clip.self, from: data))?.teamName)
        } catch {
            return .refused(message: error is URLError ? "Når inte klubben." : error.localizedDescription)
        }
    }

    /// The match on disk follows the buttons, so "Fortsätt matchen?" knows about
    /// a pause and is not asked for a match that was stopped.
    private func noteMatch(_ action: Item.Action, streamId: String, joinId: String?) {
        guard match.match?.streamId == streamId, match.match?.joinId == joinId else { return }
        switch action {
        case .pause(let type): match.setPaused(type)
        case .resume: match.setPaused(nil)
        case .stop: match.clear()
        case .clip, .result: break
        }
    }

    // MARK: - Trying again

    /// While something waits, try again, less and less often. A network that
    /// comes back and the app coming to the front call `flush()` at once.
    private func scheduleRetry() {
        guard retry == nil, items.contains(where: { $0.apiUrl == api.apiUrl }) else { return }
        let delay = retryDelay
        retryDelay = min(retryDelay * 2, 60)
        retry = Task { [weak self] in
            try? await Task.sleep(for: .seconds(delay))
            self?.retry = nil
            await self?.flush()
        }
    }

    private func dropOld(now: Date = Date()) {
        let kept = items.filter { now.timeIntervalSince($0.at) < Self.maxAge }
        guard kept.count != items.count else { return }
        items = kept
        save()
    }

    // MARK: - Disk

    private func load() {
        guard !isLoaded else { return }
        guard FileManager.default.fileExists(atPath: file.path) else {
            isLoaded = true
            return
        }
        guard let data = try? Data(contentsOf: file) else { return }
        isLoaded = true
        let saved = try? JSONDecoder().decode([Lossy<Item>].self, from: data).map(\.value)
        if saved?.contains(where: { $0 == nil }) ?? true {
            // One that cannot be understood does not take the others with it. The
            // file is put aside rather than written over.
            let aside = file.appendingPathExtension("damaged")
            try? FileManager.default.removeItem(at: aside)
            try? FileManager.default.moveItem(at: file, to: aside)
        }
        items = (saved ?? []).compactMap { $0 } + items
        // What could be read is written down again at once, or it is gone if the
        // app is stopped before anything else changes.
        if !FileManager.default.fileExists(atPath: file.path) { save() }
    }

    private func save() {
        guard isLoaded else { return }
        do {
            try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            try SafeFile.write(JSONEncoder().encode(items), to: file)
        } catch {
            NSLog("Outbox: could not be saved: \(error)")
        }
    }
}
