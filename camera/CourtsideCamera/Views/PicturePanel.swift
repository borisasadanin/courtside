import SwiftUI

/// Picture settings that can be changed while filming, for example when the
/// phone is put on a gimbal in the middle of a match. One `row` per setting.
struct PicturePanel: View {
    @ObservedObject var service: StreamService
    @ObservedObject var recording: MatchRecording
    let accent: Color
    /// Side by side in landscape, where the screen is low.
    let isWide: Bool

    /// The camera was asked to stabilize but does not, once it has settled.
    private var isUnsupported: Bool {
        guard service.isStabilizationOn, let capture = service.capture else { return false }
        return capture.requested == .off && capture.active == .off
    }

    var body: some View {
        ViewThatFits(in: .vertical) {
            content
            ScrollView { content }
        }
        .frame(maxWidth: isWide ? 560 : 300)
        .background(Color.black.opacity(0.7))
        .cornerRadius(12)
    }

    private var content: some View {
        let layout = isWide
            ? AnyLayout(HStackLayout(alignment: .top, spacing: 20))
            : AnyLayout(VStackLayout(alignment: .leading, spacing: 10))
        return layout {
            VStack(alignment: .leading, spacing: 10) {
                row(
                    "Bildstabilisering",
                    detail: isUnsupported
                        ? "Den här kameran har ingen stabilisering."
                        : "Stäng av om du använder gimbal eller stativ.",
                    isOn: Binding(
                        get: { service.isStabilizationOn },
                        set: { on in Task { await service.setStabilization(on) } }
                    )
                )

                #if DEBUG
                testControls
                #endif
            }
            .frame(maxWidth: .infinity, alignment: .leading)

            if Club.shared.supportsRecordings {
                recordingChoices
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .padding(14)
    }

    /// What the phone keeps for itself. Only for this match: the choice on the
    /// start screen is what the next one begins with.
    @ViewBuilder
    private var recordingChoices: some View {
        if !recording.session.isRecordingOnly {
            VStack(alignment: .leading, spacing: 2) {
                Text("Inspelning på telefonen")
                    .font(.subheadline.bold())
                    .foregroundColor(.white)
                ForEach(RecordingChoice.allCases) { choice in
                    choiceRow(choice)
                }
                Text(detail(of: recording.choice))
                    .font(.caption)
                    .foregroundColor(recording.choice == .off ? .orange : .white.opacity(0.7))
                    .fixedSize(horizontal: false, vertical: true)
            }
        } else {
            Text(recording.trouble == nil
                ? "Inget sänds. Matchen spelas in på telefonen i \(name(recording.quality))."
                : "Inget sänds, och matchen spelas inte in.")
                .font(.caption)
                .foregroundColor(.white.opacity(0.7))
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func choiceRow(_ choice: RecordingChoice) -> some View {
        Button {
            recording.choose(choice)
        } label: {
            HStack(spacing: 8) {
                Image(systemName: recording.choice == choice ? "largecircle.fill.circle" : "circle")
                    .foregroundColor(recording.choice == choice ? accent : .white.opacity(0.6))
                Text(choice.label)
                    .foregroundColor(.white)
                Spacer(minLength: 0)
            }
            .font(.subheadline)
            .frame(minHeight: 32)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(recording.choice == choice ? .isSelected : [])
    }

    private func detail(of choice: RecordingChoice) -> String {
        if choice != .off, recording.isFull { return "Telefonen är full, så inget mer spelas in." }
        switch choice {
        case .better:
            if recording.isBetterThanLive {
                return "Spelas in i \(name(recording.quality)). Reprisen blir bättre än sändningen."
            }
            return "Spelas in i \(name(recording.quality)), samma som sändningen."
        case .sameAsLive:
            return "Spelas in i \(name(recording.quality)) och drar mindre batteri."
        case .off:
            return "Avbrott i sändningen går inte att fylla i efteråt. Höjdpunkter utan nät går inte att rädda."
        }
    }

    private func name(_ quality: StreamQuality?) -> String {
        guard let quality else { return "" }
        return Self.name(quality, cameraHeight: service.capture?.size.map { Int(min($0.width, $0.height)) })
    }

    static func name(_ quality: StreamQuality, cameraHeight: Int?) -> String {
        if let cameraHeight, cameraHeight < Int(quality.videoSize.height) {
            return "\(cameraHeight)p (begränsas av kameran)"
        }
        return "\(quality.label) (\(quality.shortLabel))"
    }

    private func row(_ title: String, detail: String, isOn: Binding<Bool>) -> some View {
        Toggle(isOn: isOn) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.subheadline.bold())
                    .foregroundColor(.white)
                Text(detail)
                    .font(.caption)
                    .foregroundColor(.white.opacity(0.7))
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .tint(accent)
    }

    #if DEBUG
    // For the match test (#241). Goes away with #243.
    @State private var testMode = StabilizationSetting.mode

    private var testControls: some View {
        VStack(alignment: .leading, spacing: 6) {
            Picker("Testläge", selection: $testMode) {
                Text("Standard").tag(StabilizationMode.standard)
                Text("Cinematic").tag(StabilizationMode.cinematic)
                Text("Extended").tag(StabilizationMode.cinematicExtended)
            }
            .pickerStyle(.segmented)
            .disabled(!service.isStabilizationOn)
            .onChange(of: testMode) { mode in
                Task { await service.setStabilizationTestMode(mode) }
            }
            Text("Test: \(service.capture.map { "\($0.sizeName), \($0.active.name)" } ?? "läser av kameran")")
                .font(.caption2.monospacedDigit())
                .foregroundColor(.white.opacity(0.7))
        }
    }
    #endif
}
