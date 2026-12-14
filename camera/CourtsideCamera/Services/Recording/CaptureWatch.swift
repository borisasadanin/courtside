import Foundation

/// Notices when the camera or the microphone has fallen silent although the app
/// is on the screen, and says when to start it again.
///
/// iOS normally tells when a call has ended, but not always, and sometimes only
/// after the app is back. Looking at what actually arrives catches every case.
struct CaptureWatch {
    /// How long to wait before each attempt. The first is longer than any delay
    /// of a stabilized picture while it is being switched.
    static let patience: [Double] = [3, 3, 6, 10]

    private var attempts = 0

    /// `last`: when something last arrived. Nil if it never has, which is a
    /// microphone that is not allowed or a phone without a camera: nothing to mend.
    /// `started`: when it was last started, which takes a moment to show.
    mutating func shouldRestart(last: Double?, started: Double, now: Double) -> Bool {
        guard let last else { return false }
        if last > started, now - last < Self.patience[0] { attempts = 0 }
        guard now - max(last, started) >= Self.patience[min(attempts, Self.patience.count - 1)] else { return false }
        attempts += 1
        return true
    }
}
