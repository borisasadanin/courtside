import UserNotifications

/// "Inspelningen står still", shown while the photographer is in another app
/// (#269). iOS gives no app the camera in the background.
enum AwayNotice {
    private static let id = "courtside.away"

    /// Only when notifications are already allowed: the question is asked on the
    /// start screen, never in the middle of a match.
    static func show() async {
        let center = UNUserNotificationCenter.current()
        let status = await center.notificationSettings().authorizationStatus
        guard status == .authorized || status == .provisional else { return }
        let content = UNMutableNotificationContent()
        content.title = "Inspelningen står still"
        content.body = "Öppna kameran igen för att fortsätta filma matchen."
        content.sound = .default
        // A moment later, so that a quick look at another app does not set it off.
        let trigger = UNTimeIntervalNotificationTrigger(timeInterval: 2, repeats: false)
        try? await center.add(UNNotificationRequest(identifier: id, content: content, trigger: trigger))
    }

    static func hide() {
        let center = UNUserNotificationCenter.current()
        center.removePendingNotificationRequests(withIdentifiers: [id])
        center.removeDeliveredNotifications(withIdentifiers: [id])
    }
}
