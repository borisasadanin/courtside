import Foundation

/// The club's schedule from the last time there was a network, so a match can
/// be picked in a hall without one (#297).
enum ScheduleCache {
    private struct Saved: Codable {
        let apiUrl: String
        let matches: [ScheduledMatch]
    }

    private static let key = "courtside_schedule"
    /// How far ahead the schedule is kept.
    static let days = 14

    static func save(_ matches: [ScheduledMatch], apiUrl: String, defaults: UserDefaults = .standard) {
        defaults.set(try? JSONEncoder().encode(Saved(apiUrl: apiUrl, matches: matches)), forKey: key)
    }

    static func matches(on day: String, apiUrl: String?, defaults: UserDefaults = .standard) -> [ScheduledMatch] {
        guard let data = defaults.data(forKey: key), let saved = try? JSONDecoder().decode(Saved.self, from: data),
              saved.apiUrl == apiUrl
        else { return [] }
        return saved.matches.filter { $0.date == day }
    }

    static func clear(defaults: UserDefaults = .standard) { defaults.removeObject(forKey: key) }
}
