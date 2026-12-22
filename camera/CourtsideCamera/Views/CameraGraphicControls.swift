import SwiftUI

struct CameraGraphicControls: View {
    @ObservedObject var commands: CameraGraphicCommands
    let preferences: GraphicsPreferences
    /// False during automatic breaks, after the match, or without control authority.
    let available: Bool
    let canShow: Bool
    let canClose: Bool

    var body: some View {
        VStack(spacing: 4) {
            if available {
                if commands.activeID != nil {
                    Button { Task { await commands.close() } } label: {
                        VStack(spacing: 0) {
                            Image(systemName: "xmark.circle.fill")
                            Text("\(commands.remainingSeconds)").font(.caption2.monospacedDigit())
                        }.frame(width: 48, height: 48).contentShape(Rectangle())
                    }.accessibilityLabel("Stäng grafik, \(commands.remainingSeconds) sekunder kvar")
                        .disabled(commands.pending || !canClose)
                } else {
                    control(.panel, symbol: "rectangle.righthalf.filled", label: "Visa panel")
                    control(.scoreboard, symbol: "rectangle.inset.filled", label: "Visa stor resultattavla")
                }
            }
        }
        .foregroundColor(.white)
        .buttonStyle(.plain)
    }

    @ViewBuilder private func control(_ graphic: GraphicsPreferences.Graphic, symbol: String, label: String) -> some View {
        if preferences.isEnabled(graphic) {
            Button { Task { await commands.show(graphic, seconds: preferences.duration(graphic)) } } label: {
                Image(systemName: symbol).frame(width: 48, height: 48).contentShape(Rectangle())
            }.disabled(commands.pending || !canShow).accessibilityLabel(label)
        }
    }
}
