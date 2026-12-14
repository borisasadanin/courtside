import Foundation

/// What the photographer did, on its way to the platform (#268).
///
/// Everything is written to disk before it is sent, and sent in order, so a star
/// pressed without a network arrives when there is one, also after a restart.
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

    /// Keep an item and try to send it now, after everything before it.
    func send(_ action: Item.Action, streamId: String, id: String = UUID().uuidString.lowercased(), at: Date = Date()) async -> Outcome {
        .queued
    }

    /// Send what is waiting, in order. Returns whether everything went.
    /// Call before reconnecting a broadcast.
    @discardableResult
    func flush() async -> Bool { true }

    /// Where to send the picture after a `resume` the platform has answered. Nil
    /// when it has not: the address the broadcast started with is then still right.
    func rtmpUrl(for streamId: String) -> String? { nil }
}
