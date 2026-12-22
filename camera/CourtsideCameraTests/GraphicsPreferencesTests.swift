import Foundation
import XCTest
@testable import CourtsideCamera

final class GraphicsPreferencesTests: XCTestCase {
    func testDefaultsIndependenceAndPersistence() {
        let suite = "GraphicsPreferencesTests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }
        let settings = GraphicsPreferences(defaults: defaults)
        XCTAssertTrue(settings.isEnabled(.scoreboard))
        XCTAssertTrue(settings.isEnabled(.panel))
        XCTAssertEqual(settings.duration(.scoreboard), 5)
        XCTAssertEqual(settings.duration(.panel), 5)
        settings.setEnabled(false, for: .scoreboard)
        settings.setDuration(8, for: .scoreboard)
        XCTAssertTrue(settings.isEnabled(.panel))
        XCTAssertEqual(settings.duration(.panel), 5)
        settings.setEnabled(false, for: .panel)
        settings.setDuration(12, for: .panel)
        let reloaded = GraphicsPreferences(defaults: UserDefaults(suiteName: suite)!)
        XCTAssertFalse(reloaded.isEnabled(.scoreboard))
        XCTAssertFalse(reloaded.isEnabled(.panel))
        XCTAssertEqual(reloaded.duration(.scoreboard), 8)
        XCTAssertEqual(reloaded.duration(.panel), 12)
        reloaded.setEnabled(true, for: .scoreboard)
        XCTAssertTrue(reloaded.isEnabled(.scoreboard))
        XCTAssertFalse(reloaded.isEnabled(.panel))
        reloaded.setDuration(0, for: .panel)
        reloaded.setDuration(301, for: .panel)
        XCTAssertEqual(reloaded.duration(.panel), 12)
    }
}
