import Foundation
import UserNotifications

/// The part of `UNUserNotificationCenter` the reminders use, so tests can stand in for it.
protocol ReminderCenter: AnyObject {
    func add(_ request: UNNotificationRequest) async throws
    func pendingIds() async -> [String]
    func remove(_ ids: [String])
}

extension UNUserNotificationCenter: ReminderCenter {
    func pendingIds() async -> [String] { await pendingNotificationRequests().map(\.identifier) }
    func remove(_ ids: [String]) {
        removePendingNotificationRequests(withIdentifiers: ids)
        removeDeliveredNotifications(withIdentifiers: ids)
    }
}

/// Says that a match is only on this phone: 6 hours after it, after 24 hours and
/// then every day, until it is uploaded or deleted (#294).
///
/// They are made already when the filming starts and moved when it ends. If the
/// app is gone in between, for good perhaps, the phone says so all the same.
///
/// They are made by the phone itself, so they come without a network and
/// without the app running.
@MainActor
final class UploadReminders {
    static let shared = UploadReminders(center: UNUserNotificationCenter.current())

    private static let prefix = "recording-"
    private let center: ReminderCenter
    private var work: Task<Void, Never>?
    private var lastKey: [String]?
    /// Recordings whose reminders count from the end of the match.
    private var counted: Set<String> = []

    init(center: ReminderCenter) { self.center = center }

    /// Make the reminders fit the recordings. Safe to call at any time: one
    /// that is already waiting is left alone.
    /// `again` is for when notifications have just been allowed.
    func sync(_ recordings: [StoredRecording], again: Bool = false, now: Date = Date()) {
        // The recordings change twice a second during an upload.
        let key = recordings.map { "\($0.id) \(Self.needsReminder($0)) \($0.isFinished) \($0.manifest.team) \($0.manifest.opponent)" }
        guard again || key != lastKey else { return }
        lastKey = key
        let wanted = recordings.filter(Self.needsReminder).flatMap { Self.requests(for: $0, now: now) }
        // Made when the filming started, perhaps by an earlier run of the app.
        let ended = recordings.filter { $0.isFinished && Self.needsReminder($0) && !counted.contains($0.id) }.map(\.id)
        counted.formUnion(ended)
        counted.subtract(recordings.filter { !$0.isFinished }.map(\.id))
        let before = work
        work = Task {
            await before?.value
            let pending = await center.pendingIds().filter { $0.hasPrefix(Self.prefix) }
            let ids = Set(wanted.map(\.identifier))
            let live = Set(recordings.filter(Self.needsReminder).map(\.id))
            // One that has been shown is no longer pending but still lies in
            // Notification Center, so a recording that is done is removed by name.
            center.remove(recordings.filter { !live.contains($0.id) }.flatMap { Self.ids($0.id) })
            center.remove(pending.filter { id in !ids.contains(id) && !live.contains { id.contains($0) } })
            let moved = Set(ended.flatMap(Self.ids))
            for request in wanted where !pending.contains(request.identifier) || moved.contains(request.identifier) {
                // One with the same name takes the place of the one before.
                // Refused when the photographer said no to notifications.
                try? await center.add(request)
            }
        }
    }

    /// For tests: wait until everything asked for has been done.
    func settle() async { await work?.value }

    /// A deleted recording is not in the list any more.
    func remove(_ recordingId: String) { center.remove(Self.ids(recordingId)) }

    static func needsReminder(_ recording: StoredRecording) -> Bool {
        recording.isWaitingForUpload
    }

    private static func ids(_ id: String) -> [String] { ["\(prefix)\(id)-6h", "\(prefix)\(id)-daily"] }

    private static func requests(for recording: StoredRecording, now: Date) -> [UNNotificationRequest] {
        let m = recording.manifest
        let ended = m.endedAt ?? m.startedAt.addingTimeInterval(m.duration)
        let content = UNMutableNotificationContent()
        content.title = "Inte uppladdad än"
        let what = m.mode == .local ? "Matchen" : "Inspelningen av"
        content.body = "\(what) \(MatchInProgress.Match.title(m.team, m.opponent)) finns bara på den här telefonen. "
            + "Öppna appen på wifi så laddas den upp."
        if !recording.isFinished {
            content.title = "Matchen är inte avslutad"
        }
        if recording.status?.state == .failed {
            content.title = "Reprisen kunde inte göras"
            content.body = "Inspelningen av \(MatchInProgress.Match.title(m.team, m.opponent)) ligger kvar på telefonen. "
                + "Öppna Inspelningar i appen och tryck på Ladda upp nu."
        }
        content.sound = .default

        let ids = ids(recording.id)
        // The same time every day, from the day after the match.
        let time = Calendar.current.dateComponents([.hour, .minute], from: ended)
        var requests = [UNNotificationRequest(
            identifier: ids[1], content: content,
            trigger: UNCalendarNotificationTrigger(dateMatching: time, repeats: true)
        )]
        let first = ended.addingTimeInterval(6 * 3600).timeIntervalSince(now)
        if first > 0 {
            requests.append(UNNotificationRequest(
                identifier: ids[0], content: content,
                trigger: UNTimeIntervalNotificationTrigger(timeInterval: first, repeats: false)
            ))
        }
        return requests
    }
}
