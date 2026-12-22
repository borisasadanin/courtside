import SwiftUI

/// What the phone records, in what quality, and how it is uploaded (#276, #277).
struct RecordingSettingsView: View {
    /// What is broadcast in: the recording's quality when it follows along.
    let liveQuality: StreamQuality
    let openRecordings: () -> Void

    @ObservedObject private var club = Club.shared
    @ObservedObject private var store = RecordingStore.shared
    @Environment(\.dismiss) private var dismiss

    @State private var choice = RecordingSettings.choice
    @State private var quality = RecordingSettings.usableQuality
    @State private var allowsCellular = RecordingSettings.allowsCellularUpload
    @State private var scoreboardEnabled = GraphicsPreferences().isEnabled(.scoreboard)
    @State private var panelEnabled = GraphicsPreferences().isEnabled(.panel)
    @State private var scoreboardSeconds = GraphicsPreferences().duration(.scoreboard)
    @State private var panelSeconds = GraphicsPreferences().duration(.panel)
    @State private var theme = CameraGraphicThemes().selection
    @State private var themes: [CameraGraphicTheme] = []
    @State private var themesUnavailable = false
    @State private var free = RecordingSpace.free()
    private let supports1080p = StreamQuality.deviceSupports1080p

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    Text("Telefonen spelar in matchen medan du sänder. Efteråt byts reprisen och höjdpunkterna mot den bättre versionen, och filen raderas.")
                        .font(.subheadline)
                        .foregroundColor(.white.opacity(0.7))

                    if choice == .off {
                        VStack(alignment: .leading, spacing: 10) {
                            Text("Lokal inspelning är avstängd. Tappar sändningen nätet går bilden inte att rädda.")
                                .font(.subheadline)
                                .foregroundColor(.orange)
                            Button("Slå på") { choice = .better }
                                .buttonStyle(.bordered)
                        }
                    } else {
                        Toggle(isOn: Binding(
                            get: { choice == .better },
                            set: { choice = $0 ? .better : .sameAsLive }
                        )) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("Spela in i högre kvalitet än sändningen")
                                    .font(.subheadline)
                                Text("Stäng av för att spara batteri. Då spelas matchen in som den sänds.")
                                    .font(.caption)
                                    .foregroundColor(.white.opacity(0.6))
                            }
                        }
                    }

                    VStack(alignment: .leading, spacing: 8) {
                        header("Inspelningens kvalitet")
                        HStack(spacing: 8) {
                            ForEach(StreamQuality.allCases) { qualityButton($0) }
                        }
                        Text(choice == .better
                            ? "Gäller också Spela bara in."
                            : "Gäller när du väljer Spela bara in.")
                            .font(.caption)
                            .foregroundColor(.white.opacity(0.6))
                        if isRaised {
                            Text("Du sänder i \(liveQuality.label), så matcher som sänds spelas in i \(liveQuality.label). Inspelningen blir aldrig sämre än sändningen.")
                                .font(.caption)
                                .foregroundColor(.white.opacity(0.6))
                        }
                        if !supports1080p {
                            Text("Medium och Hög går inte att filma med den här telefonen.")
                                .font(.caption)
                                .foregroundColor(.white.opacity(0.6))
                        }
                        space
                    }

                    VStack(alignment: .leading, spacing: 8) {
                        header("Ladda upp")
                        Picker("Ladda upp", selection: $allowsCellular) {
                            Text("Bara wifi").tag(false)
                            Text("Även mobildata").tag(true)
                        }
                        .pickerStyle(.segmented)
                        if allowsCellular {
                            Text("En match i \(recorded.label) är cirka \(RecordingSpace.size(RecordingSpace.bytes(recorded))).")
                                .font(.caption)
                                .foregroundColor(.white.opacity(0.6))
                        }
                    }
                    VStack(alignment: .leading, spacing: 12) {
                        header("Grafiktema")
                        Picker("Tema", selection: $theme) {
                            Text("Följ klubbens inställning").tag("")
                            if !theme.isEmpty && !themes.contains(where: { $0.id == theme }) {
                                Text("Sparat val (inte tillgängligt)").tag(theme)
                            }
                            ForEach(themes) { item in Text(item.name).tag(item.id) }
                        }
                        if themesUnavailable {
                            Text("Teman kunde inte hämtas. Ditt sparade val finns kvar.")
                                .font(.caption).foregroundColor(.white.opacity(0.6))
                        }
                        header("Manuell grafik")
                        Toggle("Stor resultattavla", isOn: $scoreboardEnabled)
                        Stepper("Visas i \(scoreboardSeconds) sekunder", value: $scoreboardSeconds, in: 1...300)
                            .disabled(!scoreboardEnabled)
                        Toggle("Högerpanel", isOn: $panelEnabled)
                        Stepper("Visas i \(panelSeconds) sekunder", value: $panelSeconds, in: 1...300)
                            .disabled(!panelEnabled)
                        Text("Den lilla tavlan visas automatiskt. Paus och slutresultat styrs separat.")
                            .font(.caption)
                            .foregroundColor(.white.opacity(0.6))
                    }
                    NavigationLink("Resultattavlans Pi") { CameraPiSettingsView() }
                    PasscodeNote()
                }
                .foregroundColor(.white)
                .padding(20)
            }
            .background(Color.black)
            .navigationTitle("Lokal inspelning")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Klar") { dismiss() } }
            }
        }
        .tint(club.accent)
        .task {
            do {
                themes = try await CameraGraphicThemes.load().themes
                themesUnavailable = false
            } catch { themesUnavailable = true }
        }
        .onChange(of: theme) { CameraGraphicThemes().selection = $0 }
        .onChange(of: scoreboardEnabled) { GraphicsPreferences().setEnabled($0, for: .scoreboard) }
        .onChange(of: panelEnabled) { GraphicsPreferences().setEnabled($0, for: .panel) }
        .onChange(of: scoreboardSeconds) { GraphicsPreferences().setDuration($0, for: .scoreboard) }
        .onChange(of: panelSeconds) { GraphicsPreferences().setDuration($0, for: .panel) }
        .onChange(of: choice) { RecordingSettings.choice = $0 }
        .onChange(of: quality) { RecordingSettings.quality = $0 }
        .onChange(of: allowsCellular) {
            RecordingSettings.allowsCellularUpload = $0
            RecordingUploader.shared.cellularSettingChanged()
        }
        .onChange(of: store.totalBytes) { _ in free = RecordingSpace.free() }
    }

    private func header(_ text: String) -> some View {
        Text(text)
            .font(.caption.bold())
            .foregroundColor(.white.opacity(0.6))
            .accessibilityAddTraits(.isHeader)
    }

    private func qualityButton(_ q: StreamQuality) -> some View {
        let isSelected = q == quality
        let isDisabled = q.requires1080p && !supports1080p
        return Button { quality = q } label: {
            VStack(spacing: 4) {
                Text(q.label).font(.caption.bold())
                Text("\(RecordingSpace.size(RecordingSpace.bytes(q)))/match")
                    .font(.caption2)
                    .opacity(0.7)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 10)
            .background(isSelected ? club.accent : Color(white: 0.12))
            .foregroundColor(isSelected ? club.onAccent : .white)
            .cornerRadius(6)
            .opacity(isDisabled ? 0.4 : 1)
        }
        .disabled(isDisabled)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }

    /// What a match that is broadcast is recorded in with these choices.
    private var recorded: StreamQuality {
        choice == .off ? quality : RecordingSettings.recordedQuality(choice: choice, live: liveQuality, own: quality) ?? quality
    }

    /// The broadcast is better than what is chosen here, and decides.
    private var isRaised: Bool { choice == .better && recorded != quality }

    @ViewBuilder
    private var space: some View {
        if let free {
            let fits = RecordingSpace.matches(in: free, recorded) > 0
            Text(RecordingSpace.describe(free: free, recorded))
                .font(.subheadline)
                .foregroundColor(fits ? .white : .orange)
                .padding(.top, 4)
            if !fits {
                HStack(spacing: 10) {
                    if !isRaised, let lower = RecordingSpace.lowerThatFits(quality, free: free) {
                        Button("Byt till \(lower.label)") { quality = lower }
                    }
                    if store.recordings.contains(where: \.hasFiles) {
                        Button("Visa inspelningar") {
                            dismiss()
                            openRecordings()
                        }
                    }
                }
                .buttonStyle(.bordered)
                .font(.subheadline)
            }
        }
    }
}
