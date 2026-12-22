import Foundation

/// Local preferences for manually requested graphics. Automatic graphics are independent.
struct GraphicsPreferences {
    private let defaults: UserDefaults
    init(defaults: UserDefaults = .standard) { self.defaults = defaults }

    enum Graphic: String { case scoreboard, panel }
    private func key(_ graphic: Graphic, _ field: String) -> String { "graphics.\(graphic.rawValue).\(field)" }
    func isEnabled(_ graphic: Graphic) -> Bool {
        defaults.object(forKey: key(graphic, "enabled")) as? Bool ?? true
    }
    func setEnabled(_ enabled: Bool, for graphic: Graphic) {
        defaults.set(enabled, forKey: key(graphic, "enabled"))
    }
    func duration(_ graphic: Graphic) -> Int {
        let value = defaults.integer(forKey: key(graphic, "seconds"))
        return (1...300).contains(value) ? value : 5
    }
    func setDuration(_ seconds: Int, for graphic: Graphic) {
        guard (1...300).contains(seconds) else { return }
        defaults.set(seconds, forKey: key(graphic, "seconds"))
    }
}
