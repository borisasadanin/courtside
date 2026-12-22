import Foundation

/// State shared by transports. Only pass readings authenticated by the selected pairing.
struct CameraPiReceiver {
    enum Transport: String { case wifi, ble }
    enum Status: Equatable { case disconnected, unsynced, readingError, connected }

    private(set) var selectedDeviceID: String?
    private(set) var transport: Transport?
    private(set) var latest: CameraPiSample?
    private var clock = CameraPiClock()
    private var retiredTimebases: Set<String> = []
    private var reachable = false

    mutating func select(deviceID: String?) {
        guard selectedDeviceID != deviceID else { return }
        selectedDeviceID = deviceID
        transport = nil
        latest = nil
        retiredTimebases = []
        reachable = false
        clock = CameraPiClock()
    }

    /// Switching paths invalidates the time mapping even when the sample is unchanged.
    mutating func use(_ path: Transport?) {
        guard transport != path else { return }
        transport = path
        reachable = false
        clock = CameraPiClock()
    }

    mutating func disconnected() { reachable = false; clock = CameraPiClock() }

    /// The caller verifies identity, signature and challenge before invoking this method.
    @discardableResult
    mutating func receive(_ reading: CameraPiWiFi.Reading, via path: Transport) -> Bool {
        let sample = reading.sample
        guard let selectedDeviceID, sample.deviceId == selectedDeviceID, transport == path,
              sample.version == 1, !sample.timebaseId.isEmpty, sample.sampleId >= 0,
              sample.sampleTimeMs >= 0, sample.replyTimeMs >= sample.sampleTimeMs,
              reading.sent.isFinite, reading.received.isFinite, reading.sent >= 0,
              reading.received >= reading.sent,
              !retiredTimebases.contains(sample.timebaseId) else { return false }
        if let latest, latest.timebaseId != sample.timebaseId {
            retiredTimebases.insert(latest.timebaseId)
            self.latest = nil
            clock = CameraPiClock()
        }
        clock.select(deviceID: selectedDeviceID, timebaseID: sample.timebaseId, transport: path.rawValue)
        guard clock.add(.init(deviceID: selectedDeviceID, timebaseID: sample.timebaseId,
                              transport: path.rawValue, sent: reading.sent, received: reading.received,
                              piReply: Double(sample.replyTimeMs) / 1000)) else { return false }
        reachable = true
        if let current = latest {
            if sample.sampleId > current.sampleId { latest = sample }
        } else { latest = sample }
        return true
    }

    func mapping(at now: Double) -> CameraPiClock.Mapping? {
        guard reachable, let latest else { return nil }
        return clock.map(piTime: Double(latest.sampleTimeMs) / 1000, at: now)
    }

    func status(at now: Double) -> Status {
        guard selectedDeviceID != nil, transport != nil, reachable else { return .disconnected }
        guard let latest else { return .unsynced }
        guard mapping(at: now) != nil else { return .unsynced }
        guard latest.home != nil, latest.away != nil, latest.clock != nil else { return .readingError }
        return .connected
    }
}
