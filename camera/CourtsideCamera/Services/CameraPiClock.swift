import Foundation

/// Maps a verified Pi monotonic timebase to the camera's monotonic clock.
/// All times and uncertainties are in seconds; match-clock values are deliberately absent.
struct CameraPiClock {
    struct Measurement {
        let deviceID: String
        let timebaseID: String
        let transport: String
        let sent: Double
        let received: Double
        let piReply: Double
    }

    struct Mapping {
        let cameraTime: Double
        let uncertainty: Double
    }

    // Conservative oscillator allowance, applied as the estimate ages.
    private let driftPerSecond: Double = 0.0001
    private var identity: (device: String, timebase: String, transport: String)?
    private var best: Measurement?
    private var latestReceived: Double?
    private var latestSent: Double?

    /// Call when the selected device, Pi epoch or transport changes, before accepting replies.
    mutating func select(deviceID: String, timebaseID: String, transport: String) {
        if identity?.device != deviceID || identity?.timebase != timebaseID || identity?.transport != transport {
            identity = (deviceID, timebaseID, transport)
            best = nil
            latestReceived = nil
            latestSent = nil
        }
    }

    @discardableResult
    mutating func add(_ sample: Measurement) -> Bool {
        guard let identity, identity.device == sample.deviceID,
              identity.timebase == sample.timebaseID, identity.transport == sample.transport,
              sample.sent.isFinite, sample.received.isFinite, sample.piReply.isFinite,
              sample.sent >= 0, sample.piReply >= 0, sample.received >= sample.sent,
              latestReceived.map({ sample.received > $0 }) ?? true,
              latestSent.map({ sample.sent > $0 }) ?? true else { return false }
        latestReceived = sample.received
        latestSent = sample.sent
        // Keep the lowest uncertainty at the new observation time, including drift.
        if let best {
            let oldError = (best.received - best.sent) / 2 + (sample.received - best.received) * driftPerSecond
            if oldError <= (sample.received - sample.sent) / 2 { return true }
        }
        best = sample
        return true
    }

    /// Returns nil unless the estimate is fresh and its conservative error bound is safe.
    func map(piTime: Double, at now: Double) -> Mapping? {
        guard let best, let latestReceived, piTime.isFinite, piTime >= 0, now.isFinite,
              now >= latestReceived, now - latestReceived < 1, now >= best.received else { return nil }
        let error = (best.received - best.sent) / 2 + (now - best.sent) * driftPerSecond
        guard error <= 0.050 else { return nil }
        let cameraTime = best.sent + (best.received - best.sent) / 2 + (piTime - best.piReply)
        guard cameraTime.isFinite, cameraTime >= 0 else { return nil }
        return Mapping(cameraTime: cameraTime, uncertainty: error)
    }
}
