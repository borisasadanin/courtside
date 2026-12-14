import UIKit

/// Something about the phone that the photographer should know (#279, #280).
/// Can be closed, and then does not come back for the same level.
struct PhoneWarning: Equatable, Identifiable {
    enum Kind: String { case space, heat, battery }

    let kind: Kind
    /// Higher is worse.
    let level: Int
    let text: String
    /// Whether "Samma som sändningen" would help.
    var suggestsLighter = false

    var id: String { "\(kind.rawValue)-\(level)" }
}

/// What the phone says about itself at one moment.
struct PhoneReading: Equatable {
    /// 0–1. Nil when the phone does not say.
    var battery: Double?
    var isCharging = false
    var heat: ProcessInfo.ThermalState = .nominal
    var freeBytes: Int64?
}

/// What is being filmed, as far as the warnings are concerned.
struct FilmingLoad: Equatable {
    var isLive = true
    /// Nil when nothing is recorded on the phone.
    var recordingBytesPerSecond: Double?
    var canBeLighter = false
    /// The recording has stopped for lack of space, whatever the phone says is free.
    var hasRunOut = false
}

/// Decides which warning to show. Pure logic: one call per reading.
struct PhoneWarnings {
    /// The recording stops here, with room left for the phone itself.
    static let reservedBytes = RecordingSpace.reserve
    /// It starts again by itself when this much is free, as after an upload.
    static let enoughBytes: Int64 = 2_000_000_000

    private(set) var isFull = false
    private var wasOut = false
    /// The worst level closed so far of each kind.
    private var closed: [PhoneWarning.Kind: Int] = [:]

    mutating func close(_ warning: PhoneWarning) {
        closed[warning.kind] = max(closed[warning.kind] ?? 0, warning.level)
    }

    /// The warning to show now, the most urgent one only.
    mutating func update(_ phone: PhoneReading, _ load: FilmingLoad) -> PhoneWarning? {
        if let free = phone.freeBytes {
            if free <= Self.reservedBytes { isFull = true } else if free >= Self.enoughBytes { isFull = false }
        }
        // Full once more after there was room again is news.
        let isOut = isFull || load.hasRunOut
        if wasOut, !isOut, closed[.space] == 3 { closed[.space] = 2 }
        wasOut = isOut
        return [space(phone, load), heat(phone, load), battery(phone, load)]
            .compactMap { $0 }
            .first { $0.level > closed[$0.kind] ?? 0 }
    }

    private func space(_ phone: PhoneReading, _ load: FilmingLoad) -> PhoneWarning? {
        if isFull || load.hasRunOut {
            let rest = load.isLive ? "Det som redan är inspelat finns kvar, och sändningen fortsätter." : "Det som redan är inspelat finns kvar."
            return PhoneWarning(kind: .space, level: 3, text: "Telefonen är full. Inspelningen på telefonen har stoppats. \(rest)")
        }
        guard let free = phone.freeBytes, let rate = load.recordingBytesPerSecond, rate > 0 else { return nil }
        let minutes = Int(Double(free - Self.reservedBytes) / rate / 60)
        let level: Int
        switch minutes {
        case ..<10: level = 2
        case ..<30: level = 1
        default: return nil
        }
        let rest = load.isLive ? " Sedan stoppas inspelningen på telefonen, men sändningen fortsätter." : " Sedan stoppas inspelningen."
        return PhoneWarning(
            kind: .space, level: level,
            text: "Platsen på telefonen räcker till cirka \(max(minutes, 1)) \(minutes > 1 ? "minuter" : "minut") till.\(rest)",
            suggestsLighter: load.canBeLighter
        )
    }

    private func heat(_ phone: PhoneReading, _ load: FilmingLoad) -> PhoneWarning? {
        switch phone.heat {
        case .serious, .critical:
            let isCritical = phone.heat == .critical
            let lowered = load.isLive && load.recordingBytesPerSecond != nil ? " Sändningens kvalitet är sänkt tills den svalnat." : ""
            return PhoneWarning(
                kind: .heat, level: isCritical ? 2 : 1,
                text: (isCritical ? "Telefonen är mycket varm och kan stänga av sig." : "Telefonen är varm. Skugga den om du kan.") + lowered,
                suggestsLighter: load.canBeLighter
            )
        default:
            return nil
        }
    }

    private func battery(_ phone: PhoneReading, _ load: FilmingLoad) -> PhoneWarning? {
        guard let battery = phone.battery, !phone.isCharging else { return nil }
        let percent = Int((battery * 100).rounded())
        let level: Int
        switch percent {
        case ...5: level = 3
        case ...10: level = 2
        case ...20: level = 1
        default: return nil
        }
        return PhoneWarning(
            kind: .battery, level: level, text: "Batteriet är på \(percent) %. Koppla in en laddare om du kan.",
            suggestsLighter: load.canBeLighter
        )
    }
}

/// Follows the phone's battery, heat and free space while a match is filmed.
@MainActor
final class FilmingConditions: ObservableObject {
    @Published private(set) var warning: PhoneWarning?
    /// The phone has no room for more: the local recording stops.
    /// `MatchRecording` is told, and is the one that knows whether it has stopped.
    @Published private(set) var isFull = false
    /// So hot that the broadcast should do with less.
    @Published private(set) var isHot = false

    var load = FilmingLoad() { didSet { if load != oldValue { update() } } }

    private var warnings = PhoneWarnings()
    private let read: @MainActor () -> PhoneReading
    private var task: Task<Void, Never>?
    private var observers: [NSObjectProtocol] = []

    init(read: @escaping @MainActor () -> PhoneReading = FilmingConditions.readPhone) {
        self.read = read
    }

    func start() {
        guard task == nil else { return }
        UIDevice.current.isBatteryMonitoringEnabled = true
        for name in [ProcessInfo.thermalStateDidChangeNotification, UIDevice.batteryLevelDidChangeNotification,
                     UIDevice.batteryStateDidChangeNotification] {
            observers.append(NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.update() }
            })
        }
        // The phone does not tell when its storage fills up.
        task = Task { [weak self] in
            while !Task.isCancelled {
                self?.update()
                try? await Task.sleep(for: .seconds(10))
            }
        }
    }

    func stop() {
        task?.cancel()
        task = nil
        observers.forEach(NotificationCenter.default.removeObserver)
        observers = []
        UIDevice.current.isBatteryMonitoringEnabled = false
    }

    func closeWarning() {
        guard let warning else { return }
        warnings.close(warning)
        update()
    }

    private func update() {
        let phone = read()
        let warning = warnings.update(phone, load)
        if warning != self.warning { self.warning = warning }
        if warnings.isFull != isFull { isFull = warnings.isFull }
        let hot = phone.heat == .serious || phone.heat == .critical
        if hot != isHot { isHot = hot }
    }

    static func readPhone() -> PhoneReading {
        let device = UIDevice.current
        let folder = URL(fileURLWithPath: NSHomeDirectory())
        let values = try? folder.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey, .volumeAvailableCapacityKey])
        // With what iOS can clear out for something important. It is 0 when iOS does not know.
        let important = values?.volumeAvailableCapacityForImportantUsage.flatMap { $0 > 0 ? $0 : nil }
        return PhoneReading(
            battery: device.batteryLevel < 0 ? nil : Double(device.batteryLevel),
            isCharging: device.batteryState == .charging || device.batteryState == .full,
            heat: ProcessInfo.processInfo.thermalState,
            freeBytes: important ?? values?.volumeAvailableCapacity.map(Int64.init)
        )
    }
}
