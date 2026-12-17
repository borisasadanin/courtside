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

    /// In the corner of the match screen when nothing is broadcast. It says that
    /// the match is being recorded only when it is.
    static func badge(isRecording: Bool, trouble: MatchRecording.Trouble?) -> String {
        if trouble != nil { return "SPELAR INTE IN" }
        return isRecording ? "SPELAR IN" : "STARTAR"
    }

    /// Nothing is saved although the photographer believes so, and what to do.
    static func trouble(_ trouble: MatchRecording.Trouble) -> String {
        switch trouble {
        case .full:
            return "Matchen spelas inte in. Telefonen är full. Radera något, till exempel filmer i Bilder, så börjar inspelningen igen av sig själv."
        case .failed:
            return "Matchen spelas inte in. Filen gick inte att skriva. Appen försöker igen. Hjälper det inte: tryck Stopp och starta om telefonen."
        case .noPicture:
            return "Matchen spelas inte in. Kameran ger ingen bild. Stäng andra appar som använder kameran. Hjälper det inte: tryck Stopp och börja om."
        }
    }

    static func of(_ recording: StoredRecording, _ around: Surroundings) -> RecordingWords {
        // Put together from its pieces, with nothing to say whose it is.
        if recording.apiUrl.isEmpty {
            return .init(
                text: "Inte uppladdad. Det går inte att se vilken klubb matchen filmades för, så den laddas inte upp.",
                tone: .warning
            )
        }
        if let left = recording.upload?.leftBytes, left > 0 {
            return .init(
                text: "\(RecordingSpace.size(Int64(left))) av inspelningen ligger kvar på telefonen. Klubben har inte fått de delarna, och de går inte att ladda upp.",
                tone: .warning
            )
        }
        if recording.hasGivenUpNews, recording.isSafeToDelete, !recording.hasNews {
            return .init(
                text: "Klar, men klubben kunde inte spara matchen eller resultatet du valde. Be klubbens admin ändra det.",
                tone: .warning
            )
        }
        switch recording.status?.state {
        case .done:
            // Nothing was replaced when nothing had been broadcast.
            let what = recording.manifest.mode == .local ? "Matchen ligger på hemsidan" : "Reprisen är bytt"
            return .init(text: "Klar. \(what) och filen är borta från telefonen.", tone: .good)
        case .notNeeded:
            return .init(text: "Klar. Sändningen var hel, så filen behövdes inte och är borta från telefonen.", tone: .good)
        case .deleted:
            return .init(text: "Klubben har raderat matchen. Radera filen här också.", tone: .warning)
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
        if (recording.upload?.leftBytes ?? 0) > 0 { return "Delarna finns bara på den här telefonen." }
        if recording.upload?.completed == true, recording.status?.state != .failed {
            return "Reprisen är inte klar än. Raderar du filen nu går det inte att ladda upp den igen om något går fel."
        }
        if recording.manifest.mode == .local {
            return "Matchen finns bara på den här telefonen."
        }
        return "Sändningen finns kvar hos klubben, men i sämre kvalitet. Avbrott och höjdpunkter som saknas går inte att rädda."
    }
}
