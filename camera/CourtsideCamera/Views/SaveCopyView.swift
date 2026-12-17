import SwiftUI
import UIKit

/// Saves a recording as one film in Bilder or Filer, when the admin allows it (#284).
struct SaveCopyView: View {
    let recording: StoredRecording
    @ObservedObject private var store = RecordingStore.shared
    @ObservedObject private var club = Club.shared
    @Environment(\.dismiss) private var dismiss

    private enum Target { case photos, files }

    @State private var work: Task<Void, Never>?
    @State private var progress: Double?
    @State private var error: String?
    @State private var isSaved = false
    @State private var exported: ExportedFile?

    private struct ExportedFile: Identifiable {
        let url: URL
        var id: URL { url }
    }

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 16) {
                Text(MatchInProgress.Match.title(recording.manifest.team, recording.manifest.opponent))
                    .font(.title3.bold())
                Text("Kopian tar cirka \(RecordingSpace.size(Int64(recording.manifest.totalBytes))). Den raderas inte av sig själv, så ta bort den när du inte behöver den längre.")
                    .fixedSize(horizontal: false, vertical: true)

                if isSaved {
                    Label("Kopian är sparad", systemImage: "checkmark.circle.fill")
                        .foregroundColor(.green)
                } else if !permitted || (progress == nil && exported == nil && store[recording.id]?.hasFiles != true) {
                    Text(RecordingCopy.Failure.unavailable.localizedDescription)
                } else if let progress {
                    ProgressView(value: progress) { Text("Sätter ihop filmen. Ha appen öppen.") }
                } else {
                    button("Spara i Bilder", "photo") { save(.photos) }
                    button("Spara i Filer", "folder") { save(.files) }
                }
                if let error {
                    Text(error)
                        .font(.footnote)
                        .foregroundColor(.red)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
            }
            .foregroundColor(.white)
            .padding(20)
            .navigationTitle("Spara en kopia")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(isSaved ? "Stäng" : "Avbryt") { dismiss() } }
            }
        }
        .tint(club.accent)
        .halfSheet()
        .interactiveDismissDisabled(progress != nil)
        .sheet(item: $exported, onDismiss: RecordingCopy.clean) { file in
            FileExporter(url: file.url) { isSaved = $0 }
                .ignoresSafeArea()
        }
        .onChange(of: permitted) { allowed in
            if !allowed {
                work?.cancel()
                exported = nil
            }
        }
        .onDisappear {
            work?.cancel()
            UIApplication.shared.isIdleTimerDisabled = false
            if exported == nil { RecordingCopy.clean() }
        }
    }

    private func button(_ title: String, _ icon: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Label(title, systemImage: icon)
                .frame(maxWidth: .infinity, minHeight: 50)
                .background(Color(white: 0.2))
                .cornerRadius(10)
        }
    }

    private func allows(_ current: StoredRecording) -> Bool {
        current.permitsExport(apiUrl: Pairing.shared.credentials?.apiUrl, clubAllows: club.allowsCopies)
    }

    private var permitted: Bool { store[recording.id].map(allows) == true }

    private func checkPermission() throws {
        try Task.checkCancellation()
        guard permitted else { throw RecordingCopy.Failure.unavailable }
    }

    private func save(_ target: Target) {
        error = nil
        progress = 0
        UIApplication.shared.isIdleTimerDisabled = true
        work = Task {
            do {
                try await store.exportCopy(recording.id, allowed: allows, free: RecordingSpace.free()) { share in
                    Task { @MainActor in if progress != nil { progress = share } }
                } deliver: { url in
                    switch target {
                    case .photos:
                        try await RecordingCopy.saveToPhotos(url, checkPermission: checkPermission)
                        isSaved = true
                    case .files:
                        exported = ExportedFile(url: url)
                    }
                }
            } catch {
                if permitted { self.error = error.localizedDescription }
            }
            progress = nil
            UIApplication.shared.isIdleTimerDisabled = false
        }
    }
}

/// Filer's own "save to", moving the file rather than copying it.
private struct FileExporter: UIViewControllerRepresentable {
    let url: URL
    let onDone: (Bool) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(onDone: onDone) }

    func makeUIViewController(context: Context) -> UIDocumentPickerViewController {
        let picker = UIDocumentPickerViewController(forExporting: [url], asCopy: false)
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ controller: UIDocumentPickerViewController, context: Context) {}

    final class Coordinator: NSObject, UIDocumentPickerDelegate {
        let onDone: (Bool) -> Void
        init(onDone: @escaping (Bool) -> Void) { self.onDone = onDone }
        func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) { onDone(true) }
        func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) { onDone(false) }
    }
}
