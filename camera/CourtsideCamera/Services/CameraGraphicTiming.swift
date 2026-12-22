import Foundation

/// A verified projection from one Pi epoch to the host clock used by camera frames.
struct CameraGraphicTiming {
    let timebaseId: String
    let originMs: Int64
    let sample: CameraPiSample
    let cameraSampleTime: TimeInterval
    let observedAt: TimeInterval

    init?(authority: CameraGraphicAuthority, receiver: CameraPiReceiver, now: TimeInterval) {
        guard authority.timeMappingAvailable == true, let origin = authority.originSampleTimeMs, origin >= 0,
              let epoch = authority.timebaseId, let sample = receiver.latest,
              sample.deviceId == authority.piId, sample.timebaseId == epoch,
              let mapping = receiver.mapping(at: now), abs(now - mapping.cameraTime) <= 1 else { return nil }
        self.timebaseId = epoch
        self.originMs = origin
        self.sample = sample
        self.cameraSampleTime = mapping.cameraTime
        self.observedAt = now
    }

    func matchTime(for frameTime: TimeInterval, now: TimeInterval) -> Int? {
        guard frameTime.isFinite, now.isFinite, now >= observedAt, now - observedAt <= 1,
              frameTime <= now + 0.05, now - frameTime <= 2,
              abs(frameTime - cameraSampleTime) <= 2 else { return nil }
        let time = Double(sample.sampleTimeMs - originMs) + (frameTime - cameraSampleTime) * 1000
        guard time >= 0, time < Double(Int.max) else { return nil }
        return Int(time.rounded())
    }

    func scoreboard(for frameTime: TimeInterval, now: TimeInterval, away: Bool) -> CameraScoreboardSEI.State? {
        guard let anchor = matchTime(for: frameTime, now: now) else { return nil }
        let pictureTimeMs = Double(originMs) + Double(anchor)
        func age(since: Int64) -> Int? {
            guard since >= 0, Double(since) <= pictureTimeMs else { return nil }
            return Int(min(pictureTimeMs - Double(since), 1_000_000_000))
        }
        func figure(_ value: CameraPiSample.Score?, in range: ClosedRange<Int>) -> CameraScoreboardSEI.Figure? {
            guard let value, range.contains(value.value), let elapsed = age(since: value.sinceMs) else { return nil }
            return .init(value: value.value, ageMilliseconds: elapsed)
        }
        let clock: CameraScoreboardSEI.Clock? = sample.clock.flatMap { value in
            guard (0...600_000).contains(value.hundredths), (-1...1).contains(value.direction),
                  [1, 10, 100].contains(value.step), let elapsed = age(since: value.sinceMs) else { return nil }
            return .init(hundredths: value.hundredths, direction: value.direction, step: value.step, ageMilliseconds: elapsed)
        }
        return .init(synced: true, away: away, home: figure(sample.home, in: 0...999),
                     visitor: figure(sample.away, in: 0...999), period: figure(sample.period, in: 1...99),
                     clock: clock, anchor: .some(anchor))
    }
}

/// Shares the current clock mapping with the video queue. A command can only
/// use a recent frame on which the encoder actually placed a valid anchor.
final class CameraGraphicCapture: @unchecked Sendable {
    struct Frame: Equatable {
        let hostTime: TimeInterval
        let matchTimeMs: Int
        let timebaseId: String
        let hasScores: Bool
    }

    private let lock = NSLock()
    private var timing: CameraGraphicTiming?
    private var away = false
    private var last: Frame?
    private var first: Frame?

    func update(_ timing: CameraGraphicTiming?, away: Bool = false) {
        lock.withLock {
            if self.timing?.timebaseId != timing?.timebaseId { last = nil; first = nil }
            self.timing = timing
            self.away = away
        }
    }

    func resetFrames() { lock.withLock { last = nil; first = nil } }

    func metadata(for hostTime: TimeInterval, now: TimeInterval) -> (CameraScoreboardSEI.State, Frame?) {
        lock.withLock {
            guard let timing, let data = timing.scoreboard(for: hostTime, now: now, away: away),
                  let anchor = data.anchor ?? nil else {
                return (.init(synced: false, away: away, home: nil, visitor: nil, period: nil, clock: nil, anchor: .some(nil)), nil)
            }
            return (data, .init(hostTime: hostTime, matchTimeMs: anchor, timebaseId: timing.timebaseId,
                                hasScores: data.home != nil && data.visitor != nil && data.clock != nil))
        }
    }

    @discardableResult
    func forwarded(_ frame: Frame?) -> Bool {
        lock.withLock {
            guard let frame, timing?.timebaseId == frame.timebaseId else { last = nil; return false }
            let isFirst = first == nil
            if isFirst { first = frame }
            if last.map({ $0.hostTime <= frame.hostTime }) ?? true { last = frame }
            return isFirst
        }
    }

    func frame(at now: TimeInterval, requireScores: Bool = true) -> Frame? {
        lock.withLock {
            guard let last, let timing, timing.matchTime(for: last.hostTime, now: now) != nil,
                  now >= last.hostTime, now - last.hostTime <= 1,
                  !requireScores || last.hasScores else { return nil }
            return last
        }
    }

    var firstFrame: Frame? { lock.withLock { first } }
}
