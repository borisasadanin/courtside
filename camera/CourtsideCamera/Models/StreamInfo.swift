import Foundation

struct StreamInfo: Decodable, Equatable {
    let id: String
    let name: String
    let rtmpUrl: String
    let hlsUrl: String
    let createdAt: String
    /// The teams as the recording's card shows them. Missing before platform v0.5.0.
    let homeTeam: String?
    let awayTeam: String?
    /// The scheduled match this recording belongs to. Missing before ABL-048.
    let matchId: String?
    /// True when a returning camera got its old stream back (#261). Missing
    /// before "match-resume".
    var resumed: Bool?
    var partNumber: Int?
    /// The server's identifier for this particular start or rejoin (#307).
    var joinId: String?
    /// Absent on servers predating camera-controlled graphics.
    var cameraControlled: Bool?
}

struct StreamStatus: Decodable {
    let id: String
    let name: String
    let hlsUrl: String
    let createdAt: String
    let status: String
    let viewers: Int
}
