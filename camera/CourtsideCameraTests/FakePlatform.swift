import Foundation
import Network
import XCTest
@testable import CourtsideCamera

/// A small HTTP server that behaves as `docs/local-recording.md` says, for the
/// camera's side of the contract. A real server rather than a `URLProtocol`:
/// background uploads are made by iOS outside the app, where none is asked.
final class FakePlatform: @unchecked Sendable {
    struct Request {
        let method: String
        let path: String
        let headers: [String: String]
        let body: Data
        var json: [String: Any] { (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] ?? [:] }
        var line: String { "\(method) \(path)" }
    }

    struct Answer {
        var status = 200
        var json: Any = [String: Any]()
        static func refusal(_ status: Int, _ error: String) -> Answer {
            Answer(status: status, json: ["error": error, "message": "Nej: \(error)"])
        }
    }

    private let listener: NWListener
    private let queue = DispatchQueue(label: "fake-platform")
    private let lock = NSLock()

    // Everything below is guarded by `lock`.
    private var _requests: [Request] = []
    private var _stored: [String: Int] = [:]
    private var _puts: [String] = []
    private var _isDown = false
    private var _delay = 0.0
    private var _storeDelay = 0.0
    private var _statusDelay = 0.0
    private var _uploadsLeft = Int.max
    private var _manifests: [String: RecordingManifest] = [:]
    private var _states: [String: String] = [:]
    private var _need = "all"
    private var _addressSeries = 0
    private var _validFrom = 0
    private var _script: [(match: String, answer: Answer)] = []
    private var _matches: [[String: Any]] = []
    private var _afterAll = "processing"
    private var _notOurs: Set<String> = []
    private var _saysAccepted = true
    private var _removedMatches: Set<String> = []

    private(set) var url = ""

    init() throws {
        let parameters = NWParameters.tcp
        parameters.requiredInterfaceType = .loopback
        listener = try NWListener(using: parameters)
        let ready = DispatchSemaphore(value: 0)
        listener.stateUpdateHandler = { if case .ready = $0 { ready.signal() } }
        listener.newConnectionHandler = { [weak self] in self?.accept($0) }
        listener.start(queue: queue)
        _ = ready.wait(timeout: .now() + 5)
        url = "http://127.0.0.1:\(listener.port!.rawValue)"
    }

    func close() { listener.cancel() }

    private func locked<T>(_ body: () -> T) -> T {
        lock.lock()
        defer { lock.unlock() }
        return body()
    }

    var requests: [Request] { locked { _requests } }
    func lines(_ containing: String = "") -> [String] { requests.map(\.line).filter { containing.isEmpty || $0.contains(containing) } }
    func forget() { locked { _requests = []; _puts = [] } }

    /// Files that reached storage, in order, with repeats.
    var puts: [String] { locked { _puts } }
    var stored: [String: Int] { locked { _stored } }
    var manifests: [String: RecordingManifest] { locked { _manifests } }

    /// No answer at all: the connection is dropped.
    var isDown: Bool {
        get { locked { _isDown } }
        set { locked { _isDown = newValue } }
    }
    /// After this many more uploads storage drops the connection.
    var uploadsLeft: Int {
        get { locked { _uploadsLeft } }
        set { locked { _uploadsLeft = newValue } }
    }
    var need: String {
        get { locked { _need } }
        set { locked { _need = newValue } }
    }
    /// The state after `complete all`.
    var afterAll: String {
        get { locked { _afterAll } }
        set { locked { _afterAll = newValue } }
    }
    var matches: [[String: Any]] {
        get { locked { _matches } }
        set { locked { _matches = newValue } }
    }
    /// False for a platform from before `manifestAccepted`.
    var saysAccepted: Bool {
        get { locked { _saysAccepted } }
        set { locked { _saysAccepted = newValue } }
    }
    func removeMatch(_ id: String) { locked { _ = _removedMatches.insert(id) } }
    /// Answers come this much later, though the request has been taken in.
    var delay: Double {
        get { locked { _delay } }
        set { locked { _delay = newValue } }
    }
    /// Files take this long to arrive, and the answer to how a recording stands is
    /// as old as `statusDelay` when it comes.
    var storeDelay: Double {
        get { locked { _storeDelay } }
        set { locked { _storeDelay = newValue } }
    }
    var statusDelay: Double {
        get { locked { _statusDelay } }
        set { locked { _statusDelay = newValue } }
    }
    func setState(_ state: String, of id: String) { locked { _states[id] = state } }
    /// The recording belongs to another pairing.
    func giveAway(_ id: String) { locked { _ = _notOurs.insert(id) } }
    func replaceManifest(_ id: String, _ change: (inout RecordingManifest) -> Void) { locked { change(&_manifests[id]!) } }
    func expireAddresses() { locked { _validFrom = _addressSeries + 1 } }
    func lose(_ file: String) { locked { _stored[file] = nil } }

    /// The next request whose line contains `match`, or is `match` without its
    /// last character when that is `$`, gets this answer.
    func next(_ match: String, _ answer: Answer) { locked { _script.append((match, answer)) } }

    // MARK: - HTTP

    private func accept(_ connection: NWConnection) {
        connection.start(queue: queue)
        read(connection, Data())
    }

    private func read(_ connection: NWConnection, _ buffer: Data, isLate: Bool = false) {
        if let (request, rest) = Self.parse(buffer) {
            if request.method == "PUT", request.path.hasPrefix("/storage/"), !isLate, storeDelay > 0 {
                queue.asyncAfter(deadline: .now() + storeDelay) { self.read(connection, buffer, isLate: true) }
                return
            }
            let down = locked { _isDown }
            let isStatus = request.method == "GET" && request.path.hasPrefix("/api/recordings/")
            guard !down, let answer = handle(request) else {
                connection.cancel()
                return
            }
            let body = answer.status == 204 ? Data() : (try? JSONSerialization.data(withJSONObject: answer.json)) ?? Data()
            var head = "HTTP/1.1 \(answer.status) X\r\nContent-Type: application/json\r\n"
            if answer.status != 204 { head += "Content-Length: \(body.count)\r\n" }
            let bytes = Data((head + "\r\n").utf8) + body
            queue.asyncAfter(deadline: .now() + locked { isStatus ? max(_delay, _statusDelay) : _delay }) {
                connection.send(content: bytes, completion: .contentProcessed { _ in })
            }
            read(connection, rest)
            return
        }
        connection.receive(minimumIncompleteLength: 1, maximumLength: 1 << 20) { [weak self] data, _, done, error in
            guard let self, let data, !data.isEmpty, error == nil else {
                if done || error != nil { connection.cancel() }
                return
            }
            self.read(connection, buffer + data)
        }
    }

    private static func parse(_ buffer: Data) -> (Request, Data)? {
        guard let end = buffer.range(of: Data("\r\n\r\n".utf8)) else { return nil }
        let head = String(decoding: buffer[buffer.startIndex..<end.lowerBound], as: UTF8.self).components(separatedBy: "\r\n")
        let first = head[0].split(separator: " ")
        var headers: [String: String] = [:]
        for line in head.dropFirst() {
            guard let colon = line.firstIndex(of: ":") else { continue }
            headers[line[..<colon].lowercased()] = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
        }
        let length = Int(headers["content-length"] ?? "0") ?? 0
        guard buffer.distance(from: end.upperBound, to: buffer.endIndex) >= length else { return nil }
        let bodyEnd = buffer.index(end.upperBound, offsetBy: length)
        return (
            Request(method: String(first[0]), path: String(first[1]), headers: headers, body: Data(buffer[end.upperBound..<bodyEnd])),
            Data(buffer[bodyEnd...])
        )
    }

    // MARK: - The contract

    private func handle(_ request: Request) -> Answer? {
        lock.lock()
        defer { lock.unlock() }
        _requests.append(request)
        // "…$": that line exactly.
        if let i = _script.firstIndex(where: {
            $0.match.hasSuffix("$") ? request.line == String($0.match.dropLast()) : request.line.contains($0.match)
        }) {
            return _script.remove(at: i).answer
        }
        let path = request.path.split(separator: "?")[0].split(separator: "/").map(String.init)
        if path.first == "storage" { return store(request, path) }
        if request.headers["x-device-token"] != "token" { return .refusal(401, "not_paired") }
        switch (request.method, path.count) {
        case ("POST", 2) where path[1] == "recordings":
            guard let manifest = try? RecordingManifest.decoder.decode(RecordingManifest.self, from: request.body) else {
                return .refusal(400, "invalid_manifest")
            }
            if _notOurs.contains(manifest.recordingId) { return .refusal(403, "not_yours") }
            let isAccepted = receive(manifest)
            var json = status(manifest.recordingId)
            if _saysAccepted { json["manifestAccepted"] = isAccepted }
            return Answer(status: 200, json: json)
        case ("GET", 3) where path[1] == "recordings":
            guard _manifests[path[2]] != nil else { return .refusal(404, "not_found") }
            if _notOurs.contains(path[2]) { return .refusal(403, "not_yours") }
            return Answer(json: status(path[2]))
        case ("POST", 4) where path[3] == "upload-urls":
            guard ["waiting", "failed"].contains(_states[path[2]]) else { return .refusal(409, "not_waiting") }
            _addressSeries += 1
            var urls: [String: String] = [:]
            let files = request.json["files"] as? [String] ?? []
            guard files.count <= 200 else { return .refusal(400, "too_many") }
            for file in files { urls[file] = "\(url)/storage/\(path[2])/\(file)?series=\(_addressSeries)" }
            return Answer(json: ["contentType": "video/mp4", "expiresAt": "2026-12-15T00:00:00.000Z", "urls": urls])
        case ("POST", 4) where path[3] == "complete":
            guard ["waiting", "failed"].contains(_states[path[2]]) else { return Answer(status: 202, json: status(path[2])) }
            guard _manifests[path[2]]?.final == true else { return .refusal(409, "not_final") }
            let missing = missing(path[2])
            if request.json["scope"] as? String == "all" {
                if !missing.isEmpty { return Answer(status: 409, json: status(path[2])) }
                _states[path[2]] = _afterAll
            }
            return Answer(status: 202, json: status(path[2]))
        case ("GET", 2) where path[1] == "matches":
            return Answer(json: _matches)
        case ("PUT", 3) where path[2] == "recording-only":
            return Answer(json: ["matchId": "m1"])
        default:
            return Answer(status: 200, json: ["id": "x", "status": "ok", "rtmpUrl": "rtmp://here/again", "partNumber": 2, "teamName": "Gästerna"])
        }
    }

    /// As the platform does (`recordings.ts`): once it is at work, or done, only
    /// which match it was and the result can still be changed.
    private func receive(_ manifest: RecordingManifest) -> Bool {
        let id = manifest.recordingId
        let state = _states[id] ?? "waiting"
        guard let before = _manifests[id] else {
            _manifests[id] = manifest
            _states[id] = state
            return state != "deleted"
        }
        if state == "deleted" { return false }
        if before.final, !manifest.final { return false }
        if before.final, let a = before.sentAt, let b = manifest.sentAt, a > b { return false }
        guard ["processing", "done", "not_needed"].contains(state) || _need == "none" else {
            _manifests[id] = manifest
            return true
        }
        func filmed(_ m: RecordingManifest) -> ([RecordingManifest.Part], [RecordingManifest.Event]) {
            (m.parts, m.events.filter { $0.type != .result })
        }
        guard filmed(before) == filmed(manifest) else { return false }
        if let matchId = manifest.matchId, _removedMatches.contains(matchId) { return false }
        _manifests[id] = manifest
        return true
    }

    private func store(_ request: Request, _ path: [String]) -> Answer? {
        guard _uploadsLeft > 0 else { return nil }
        let series = Int(request.path.components(separatedBy: "series=").last ?? "") ?? 0
        guard series >= _validFrom else { return .refusal(403, "expired") }
        guard request.headers["content-type"] == "video/mp4", request.headers["x-device-token"] == nil else {
            return .refusal(400, "bad_headers")
        }
        _uploadsLeft -= 1
        let file = path.dropFirst().joined(separator: "/")
        _stored[file] = request.body.count
        _puts.append(path.dropFirst(2).joined(separator: "/"))
        return Answer(status: 200)
    }

    private func missing(_ id: String) -> [String] {
        guard let manifest = _manifests[id] else { return [] }
        return manifest.files.filter { _stored["\(id)/\($0.name)"] != $0.bytes }.map(\.name)
    }

    private func status(_ id: String) -> [String: Any] {
        let files = _manifests[id]?.files ?? []
        let missing = Set(missing(id))
        let state = _need == "none" ? "not_needed" : _states[id] ?? "waiting"
        return [
            "recordingId": id, "state": state, "need": _need,
            "missing": files.map(\.name).filter(missing.contains),
            "streamId": NSNull(), "receivedBytes": 0, "totalBytes": files.reduce(0) { $0 + $1.bytes },
            "error": state == "failed" ? "Ljudet saknas" as Any : NSNull()
        ]
    }
}

/// Waits until `condition` holds, or fails.
@MainActor
func eventually(
    _ what: String, within seconds: Double = 20, file: StaticString = #filePath, line: UInt = #line,
    _ condition: @MainActor () -> Bool
) async {
    let end = Date().addingTimeInterval(seconds)
    while !condition() {
        guard Date() < end else { return XCTFail("Aldrig: \(what)", file: file, line: line) }
        try? await Task.sleep(for: .milliseconds(20))
    }
}

func temporaryFolder() -> URL {
    let url = FileManager.default.temporaryDirectory.appendingPathComponent("test-\(UUID().uuidString)", isDirectory: true)
    try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    return url
}

func temporaryDefaults() -> UserDefaults { UserDefaults(suiteName: "test-\(UUID().uuidString)")! }

/// A value the tests change and the app reads from any thread.
final class Box<Value>: @unchecked Sendable {
    private let lock = NSLock()
    private var _value: Value
    var value: Value {
        get { lock.withLock { _value } }
        set { lock.withLock { _value = newValue } }
    }
    init(_ value: Value) { _value = value }
}
