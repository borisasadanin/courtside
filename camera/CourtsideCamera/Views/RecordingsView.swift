import LocalAuthentication
import SwiftUI

/// The recordings on this phone and how far their upload has come (#281).
struct RecordingsView: View {
    @ObservedObject private var store = RecordingStore.shared
    @ObservedObject private var uploader = RecordingUploader.shared
    @ObservedObject private var network = NetworkStatus.shared
    @ObservedObject private var club = Club.shared
    @ObservedObject private var match = MatchInProgress.shared
    @Environment(\.dismiss) private var dismiss

    @State private var deleting: StoredRecording?
    /// The club has deleted the match, and the file here should go too.
    @State private var deletingToo: StoredRecording?
    @State private var copying: StoredRecording?
    @State private var message: String?

    var body: some View {
        NavigationStack {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 12) {
                    if store.recordings.isEmpty {
                        Text("Här visas matcher som spelats in på telefonen. De laddas upp av sig själva efter matchen och raderas när klubben har tagit emot dem.")
                            .font(.subheadline)
                            .foregroundColor(.white.opacity(0.7))
                    } else {
                        Text("Tar \(RecordingSpace.size(Int64(store.totalBytes))) på telefonen. Filerna raderas av sig själva när klubben har tagit emot dem.")
                            .font(.subheadline)
                            .foregroundColor(.white.opacity(0.7))
                        PasscodeNote()
                    }
                    ForEach(store.recordings) { recording in
                        row(recording)
                    }
                }
                .padding(20)
            }
            .background(Color.black)
            .navigationTitle("Inspelningar")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Klar") { dismiss() } }
            }
        }
        .tint(club.accent)
        .sheet(item: $deleting) { recording in
            DeleteRecordingView(recording: recording, canUpload: words(recording).canUpload) { uploadNow(recording) }
        }
        .sheet(item: $copying) { SaveCopyView(recording: $0) }
        .alert(
            "Radera filen?", isPresented: Binding(get: { deletingToo != nil }, set: { if !$0 { deletingToo = nil } }),
            presenting: deletingToo
        ) { recording in
            Button("Radera", role: .destructive) { Task { try? await uploader.delete(recording.id) } }
            Button("Avbryt", role: .cancel) {}
        } message: { _ in
            Text("Klubben har raderat matchen, så filen ska bort från telefonen också. Den går inte att få tillbaka.")
        }
        .alert("Väntar på wifi", isPresented: Binding(get: { message != nil }, set: { if !$0 { message = nil } })) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(message ?? "")
        }
    }

    private func words(_ recording: StoredRecording) -> RecordingWords {
        .of(recording, .init(
            apiUrl: Pairing.shared.credentials?.apiUrl,
            supportsRecordings: club.supportsRecordings,
            isOnline: network.isOnline,
            isWifi: network.isWifi,
            allowsCellular: RecordingSettings.allowsCellularUpload,
            isFilming: uploader.isFilming,
            current: uploader.current,
            sentBytes: uploader.sentBytes(recording)
        ))
    }

    private func row(_ recording: StoredRecording) -> some View {
        let words = words(recording)
        let m = recording.manifest
        let hasSomething = recording.bytesOnPhone > 0
        return VStack(alignment: .leading, spacing: 10) {
            VStack(alignment: .leading, spacing: 4) {
                Text(MatchInProgress.Match.title(m.team, m.opponent))
                    .font(.headline)
                    .foregroundColor(.white)
                Text(detail(recording))
                    .font(.caption)
                    .foregroundColor(.white.opacity(0.6))
            }
            Text(words.text)
                .font(.subheadline)
                .foregroundColor(color(words.tone))
                .fixedSize(horizontal: false, vertical: true)
            if let progress = words.progress {
                ProgressView(value: progress)
                    .tint(club.accent)
                    .accessibilityHidden(true)
            }
            HStack(spacing: 10) {
                if words.canUpload {
                    Button("Ladda upp nu") { uploadNow(recording) }
                        .buttonStyle(.borderedProminent)
                        .foregroundColor(club.onAccent)
                }
                if recording.mayBeCopied(apiUrl: Pairing.shared.credentials?.apiUrl, clubAllows: club.allowsCopies) {
                    Button("Spara en kopia") { copying = recording }
                        .buttonStyle(.bordered)
                }
                Spacer(minLength: 0)
                if recording.isFinished || match.match == nil {
                    Button { delete(recording) } label: {
                        // Nothing to lose there, so nothing red about it.
                        Image(systemName: hasSomething ? "trash" : "xmark")
                            .foregroundColor(hasSomething ? .red : .white.opacity(0.5))
                            .frame(minWidth: 32, minHeight: 32)
                    }
                    .accessibilityLabel(hasSomething ? "Radera" : "Ta bort från listan")
                }
            }
            .font(.subheadline)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(white: 0.12))
        .cornerRadius(10)
    }

    /// "14 dec · 1 tim 52 min · 4,4 GB · Hög"
    private func detail(_ recording: StoredRecording) -> String {
        let m = recording.manifest
        let sv = Locale(identifier: "sv_SE")
        var parts = [m.startedAt.formatted(.dateTime.day().month(.abbreviated).locale(sv))]
        let minutes = Int((m.duration / 60).rounded())
        parts.append(minutes >= 60 ? "\(minutes / 60) tim \(minutes % 60) min" : "\(max(1, minutes)) min")
        if recording.bytesOnPhone > 0 { parts.append(RecordingSpace.size(Int64(recording.bytesOnPhone))) }
        if let quality = m.parts.first.flatMap({ StreamQuality(rawValue: $0.quality) }) { parts.append(quality.label) }
        return parts.joined(separator: " · ")
    }

    private func color(_ tone: RecordingWords.Tone) -> Color {
        switch tone {
        case .plain: return .white.opacity(0.85)
        case .good: return .green
        case .warning: return .orange
        }
    }

    private func uploadNow(_ recording: StoredRecording) {
        uploader.uploadNow(recording.id)
        if network.isOnline, !network.isWifi, !RecordingSettings.allowsCellularUpload {
            message = "Telefonen är inte på wifi. Uppladdningen börjar av sig själv när den är det. Vill du använda mobildata ändrar du det under Lokal inspelning på startsidan."
        }
    }

    private func delete(_ recording: StoredRecording) {
        // Nothing is lost: the platform has it, or the files are already gone.
        if recording.isSafeToDelete || recording.bytesOnPhone == 0 {
            Task { try? await uploader.delete(recording.id) }
        } else if recording.status?.state == .deleted {
            deletingToo = recording
        } else {
            deleting = recording
        }
    }
}

/// Says what is lost, and asks for a button held in (#282).
struct DeleteRecordingView: View {
    let recording: StoredRecording
    let canUpload: Bool
    let uploadNow: () -> Void
    @ObservedObject private var club = Club.shared
    @Environment(\.dismiss) private var dismiss
    @State private var error: String?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    Text(MatchInProgress.Match.title(recording.manifest.team, recording.manifest.opponent))
                        .font(.title3.bold())
                    Text(RecordingWords.loss(recording))
                        .font(.body)
                        .fixedSize(horizontal: false, vertical: true)
                    Text("En raderad inspelning går inte att få tillbaka.")
                        .font(.subheadline)
                        .foregroundColor(.white.opacity(0.7))

                    if canUpload {
                        Button {
                            uploadNow()
                            dismiss()
                        } label: {
                            Text("Ladda upp nu")
                                .fontWeight(.semibold)
                                .frame(maxWidth: .infinity, minHeight: 50)
                                .background(club.accent)
                                .foregroundColor(club.onAccent)
                                .cornerRadius(10)
                        }
                        .padding(.top, 8)
                    }
                    HoldToDelete {
                        Task {
                            do {
                                try await RecordingUploader.shared.delete(recording.id)
                                dismiss()
                            } catch {
                                self.error = "Filen kunde inte raderas. Försök igen."
                            }
                        }
                    }
                    .padding(.top, canUpload ? 24 : 8)
                    if let error {
                        Text(error).font(.footnote).foregroundColor(.red)
                    }
                }
                .foregroundColor(.white)
                .padding(20)
            }
            .navigationTitle("Radera inspelningen?")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Avbryt") { dismiss() } }
            }
        }
        .tint(club.accent)
        .halfSheet()
    }
}

/// One calm line when the phone has no passcode: iOS encrypts the files with it (#284).
struct PasscodeNote: View {
    private var hasPasscode: Bool {
        LAContext().canEvaluatePolicy(.deviceOwnerAuthentication, error: nil)
    }

    var body: some View {
        if !hasPasscode {
            Label("Telefonen har ingen lösenkod, så inspelningarna är sämre skyddade om den kommer bort.", systemImage: "lock.open")
                .font(.footnote)
                .foregroundColor(.white.opacity(0.7))
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}
