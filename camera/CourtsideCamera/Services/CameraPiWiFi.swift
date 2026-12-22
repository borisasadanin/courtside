import Foundation
import Security

struct CameraPiSample: Decodable {
    struct Score: Decodable { let value: Int; let sinceMs: Int64 }
    struct Clock: Decodable { let hundredths: Int; let direction: Int; let step: Int; let sinceMs: Int64 }
    let version: Int
    let nonce: String
    let deviceId: String
    let timebaseId: String
    let sampleId: Int64
    let sampleTimeMs: Int64
    let replyTimeMs: Int64
    let home: Score?
    let away: Score?
    let period: Score?
    let clock: Clock?
}

/// A separate session leaves the video connection and system Wi-Fi configuration untouched.
final class CameraPiWiFi: NSObject, URLSessionTaskDelegate {
    enum Failure: Error { case unavailable, invalidURL, invalidResponse, random }
    struct Reading {
        let sample: CameraPiSample
        let sent: Double
        let received: Double
        var payload: Data? = nil
        var signature: Data? = nil
    }
    private struct Envelope: Decodable { let payload: Data; let signature: Data }
    private let pairing: CameraPiPairing
    private let transport: ((URLRequest) async throws -> (Data, URLResponse))?
    private lazy var session = URLSession(configuration: .ephemeral, delegate: self, delegateQueue: nil)

    init(pairing: CameraPiPairing, transport: ((URLRequest) async throws -> (Data, URLResponse))? = nil) {
        self.pairing = pairing
        self.transport = transport
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    func read(challenge: String? = nil) async throws -> Reading {
        guard let device = pairing.selected, let base = device.wifiURL else { throw Failure.unavailable }
        guard let parts = URLComponents(url: base, resolvingAgainstBaseURL: false),
              parts.scheme?.lowercased() == "https", parts.host?.isEmpty == false,
              parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil,
              let url = URL(string: "/api/camera/v1/sample", relativeTo: base)?.absoluteURL else { throw Failure.invalidURL }
        let nonce: String
        if let challenge {
            guard Data(base64Encoded: challenge)?.count == 16 else { throw Failure.invalidResponse }
            nonce = challenge
        } else {
            var bytes = [UInt8](repeating: 0, count: 16)
            guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else { throw Failure.random }
            nonce = Data(bytes).base64EncodedString()
        }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 5)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(["nonce": nonce])
        let sent = ProcessInfo.processInfo.systemUptime
        let (data, response): (Data, URLResponse)
        if let transport { (data, response) = try await transport(request) }
        else { (data, response) = try await session.data(for: request) }
        guard let http = response as? HTTPURLResponse, http.statusCode == 200, http.url == url,
              pairing.selected == device else { throw Failure.invalidResponse }
        let envelope = try JSONDecoder().decode(Envelope.self, from: data)
        let payload = try pairing.verify(payload: envelope.payload, signature: envelope.signature, nonce: nonce)
        let sample = try JSONDecoder().decode(CameraPiSample.self, from: payload)
        guard sample.sampleId >= 0, sample.sampleTimeMs >= 0, sample.replyTimeMs >= sample.sampleTimeMs else { throw Failure.invalidResponse }
        return Reading(sample: sample, sent: sent, received: ProcessInfo.processInfo.systemUptime,
                       payload: challenge == nil ? nil : payload, signature: challenge == nil ? nil : envelope.signature)
    }
}
