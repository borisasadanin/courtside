import XCTest
@testable import CourtsideCamera

final class CameraGraphicThemesTests: XCTestCase {
    func testStartOptionIsClosedWithoutAnExplicitTrialAndAPairedBoard() {
        XCTAssertNil(CameraGraphicsTrial.startOption(matchId: "match", enabled: false, hasPi: { true }, theme: { "summer" }))
        XCTAssertNil(CameraGraphicsTrial.startOption(matchId: "match", enabled: true, hasPi: { false }, theme: { "summer" }))
        XCTAssertNil(CameraGraphicsTrial.startOption(matchId: nil, enabled: true, hasPi: { true }, theme: { "summer" }))
        XCTAssertEqual(CameraGraphicsTrial.startOption(matchId: "match", enabled: true, hasPi: { true }, theme: { "summer" }),
                       CameraGraphicsStart(theme: "summer"))
    }
    func testCatalogAndSavedChoice() throws {
        let json = #"{"version":"1","themes":[{"id":"summer","name":"Sommar"},{"id":"halloween","name":"Halloween"}]}"#
        let catalog = try JSONDecoder().decode(CameraGraphicThemeCatalog.self, from: Data(json.utf8))
        XCTAssertEqual(catalog.themes.map(\.id), ["summer", "halloween"])
        let suite = "CameraGraphicThemesTests.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let preferences = CameraGraphicThemes(defaults: defaults)
        XCTAssertEqual(preferences.selection, "")
        preferences.selection = "summer"
        XCTAssertEqual(CameraGraphicThemes(defaults: defaults).selection, "summer")
        preferences.selection = ""
        XCTAssertEqual(preferences.selection, "")
    }
}
