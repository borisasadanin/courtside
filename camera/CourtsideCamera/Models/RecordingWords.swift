import Foundation

/// What is said about a recording, in the list and before it is deleted.
struct RecordingWords: Equatable {
    enum Tone { case plain, good, warning }

    let text: String
    let tone: Tone
    /// 0–1 while it is being uploaded.
    var progress: Double?
    var canUpload = false

    /// What the phone and the app are up to, beside the recording itself.
    struct Surroundings {
        var apiUrl: String?
        var supportsRecordings = true
        var isOnline = true
        var isWifi = true
        var allowsCellular = false
        var isFilming = false
        /// The recording being uploaded now.
        var current: String?
        var sentBytes: Int64 = 0
    }

    static func of(_ recording: StoredRecording, _ around: Surroundings) -> RecordingWords {
        switch recording.status?.state {
        case .done:
            return .init(text: "Klar. Reprisen är bytt och filen är borta från telefonen.", tone: .good)
        case .notNeeded:
            return .init(text: "Klar. Sändningen var hel, så filen behövdes inte och är borta från telefonen.", tone: .good)
        case .deleted:
            return .init(text: "Klubben har tagit bort matchen. Filen ligger kvar här tills du raderar den.", tone: .warning)
        default:
            break
        }
        guard recording.isFinished else {
            return .init(text: around.isFilming ? "Spelar in" : "Inte avslutad", tone: .plain)
        }
        guard recording.apiUrl == around.apiUrl else {
            let club = URL(string: recording.apiUrl)?.host ?? recording.apiUrl
            return .init(text: "Inte uppladdad. Filmad för \(club), som telefonen inte är kopplad till nu.", tone: .warning)
        }
        switch recording.status?.state {
        case .processing:
            return .init(text: "Uppladdad. Klubben gör i ordning reprisen.", tone: .plain)
        case .failed:
            let why = recording.status?.error ?? "Något gick fel hos klubben."
            return .init(text: "Reprisen kunde inte göras. \(why)", tone: .warning, canUpload: true)
        default:
            break
        }
        if recording.upload?.completed == true {
            return .init(text: "Uppladdad. Klubben gör i ordning reprisen.", tone: .plain)
        }
        guard around.supportsRecordings else {
            return .init(text: "Inte uppladdad. Klubbens plattform behöver uppdateras först.", tone: .warning)
        }
        if recording.upload?.isSomebodyElses == true {
            return .init(
                text: "Inte uppladdad. Klubben räknar den till en annan kamera, kanske för att telefonen har kopplats om. Filen ligger kvar här.",
                tone: .warning, canUpload: true
            )
        }
        if let error = recording.upload?.error {
            return .init(text: "Inte uppladdad. \(error)", tone: .warning, canUpload: true)
        }
        if around.isFilming { return .init(text: "Inte uppladdad. Väntar tills matchen är slut.", tone: .plain) }
        if !around.isOnline { return .init(text: "Inte uppladdad. Väntar på nät.", tone: .plain, canUpload: true) }
        if !around.isWifi && !around.allowsCellular {
            return .init(text: "Inte uppladdad. Väntar på wifi.", tone: .plain, canUpload: true)
        }
        if around.current == recording.id {
            let total = max(1, recording.manifest.totalBytes)
            let share = min(1, Double(around.sentBytes) / Double(total))
            return .init(text: "Laddar upp, \(Int(share * 100)) %", tone: .plain, progress: share)
        }
        return .init(text: "Inte uppladdad", tone: .plain, canUpload: true)
    }

    /// What is lost if it is deleted now.
    static func loss(_ recording: StoredRecording) -> String {
        if recording.status?.state == .deleted {
            return "Klubben har tagit bort matchen. Filen finns bara på den här telefonen."
        }
        if recording.upload?.completed == true, recording.status?.state != .failed {
            return "Reprisen är inte klar än. Raderar du filen nu går det inte att ladda upp den igen om något går fel."
        }
        if recording.manifest.mode == .local {
            return "Matchen finns bara på den här telefonen."
        }
        return "Sändningen finns kvar hos klubben, men i sämre kvalitet. Avbrott och höjdpunkter som saknas går inte att rädda."
    }
}
