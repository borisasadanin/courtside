import HaishinKit
import SwiftUI
import XCTest
@testable import CourtsideCamera

/// Pictures of the match screen with a synthetic camera, to look at. Writes to
/// the folder in TEST_RUNNER_SHOTS, and is skipped without it.
@MainActor
final class ScreenshotTests: XCTestCase {
    func testMatchScreen() async throws {
        guard let path = ProcessInfo.processInfo.environment["SHOTS"] else { throw XCTSkip("Needs SHOTS") }
        let folder = URL(fileURLWithPath: path)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)

        var phone = PhoneReading(battery: 0.6, heat: .nominal, freeBytes: 50_000_000_000)
        try await film(.test(streamId: nil), conditions: FilmingConditions { phone }) { shot in
            try await shot(folder.appendingPathComponent("1-bara-inspelning.png"), 4)
        }
        let conditions = FilmingConditions { phone }
        try await film(.test(streamId: "x"), conditions: conditions) { shot in
            try await shot(folder.appendingPathComponent("2-utan-nat.png"), 4)
            phone.battery = 0.19
            conditions.load.canBeLighter.toggle()
            conditions.load.canBeLighter.toggle()
            try await shot(folder.appendingPathComponent("3-batterivarning.png"), 1)
            conditions.closeWarning()
            phone.freeBytes = 900_000_000
            conditions.load.canBeLighter.toggle()
            conditions.load.canBeLighter.toggle()
            try await shot(folder.appendingPathComponent("4-fullt.png"), 2)
        }
            phone = PhoneReading(battery: 0.6, heat: .nominal, freeBytes: 50_000_000_000)
        for (n, choice) in [(5, RecordingChoice.better), (6, .off)] {
            try await film(.test(streamId: "x"), conditions: FilmingConditions { phone }, choice: choice, showsPanel: true) { shot in
                try await shot(folder.appendingPathComponent("\(n)-panel-\(choice.rawValue).png"), 4)
                // The fullest the screen gets: panel, warning and a message.
                phone.battery = 0.1
                try await shot(folder.appendingPathComponent("\(n)-panel-\(choice.rawValue)-varning.png"), 11)
                phone.battery = 0.6
            }
        }
    }

    private func film(
        _ session: MatchSession, conditions: FilmingConditions, choice: RecordingChoice = .better, showsPanel: Bool = false,
        _ body: ((URL, Double) async throws -> Void) async throws -> Void
    ) async throws {
        let service = StreamService()
        let camera = SyntheticCamera(mixer: service.mixer, videoDelay: 0.1)
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let recording = MatchRecording(session: session, choice: choice, quality: .high, liveQuality: .low)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(
            rootView: StreamView(
                session: session, service: service, recording: recording, conditions: conditions, showsPanel: showsPanel
            ) { _ in }.preferredColorScheme(.dark)
        )
        window.makeKeyAndVisible()
        await camera.run()
        try await body { url, seconds in
            try await Task.sleep(for: .seconds(seconds))
            let image = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in
                window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
            }
            try image.pngData()!.write(to: url)
        }
        window.rootViewController = nil
        window.isHidden = true
        await camera.stop()
        try await Task.sleep(for: .seconds(2))
        for recording in RecordingStore.shared.recordings { try? RecordingStore.shared.delete(recording.id) }
    }
}
