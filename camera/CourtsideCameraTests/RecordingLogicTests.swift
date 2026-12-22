import AVFoundation
import XCTest
@testable import CourtsideCamera

final class RecordingHistoryFormatTests: XCTestCase {
    func testOldEventAndNewHistoryRoundTrip() throws {
        let old = Data(#"{"id":"old","type":"pause","at":"2025-01-01T00:00:00Z"}"#.utf8)
        let decoded = try RecordingManifest.decoder.decode(RecordingManifest.Event.self, from: old)
        XCTAssertNil(decoded.piReading)
        XCTAssertNil(decoded.monotonicTime)
        var event = RecordingManifest.Event(id: "reading", type: .piReading, at: decoded.at)
        event.monotonicTime = 42
        event.part = 2
        event.offset = 1.25
        event.piReading = .init(sampleId: 7, timebaseId: "epoch", sampleTimeMs: 1000,
                                home: 0, away: 2, period: 1, clockHundredths: 0,
                                clockDirection: -1, clockStep: 0, uncertainty: 0.01)
        let data = try RecordingManifest.encoder.encode(event)
        XCTAssertEqual(try RecordingManifest.decoder.decode(RecordingManifest.Event.self, from: data), event)
        XCTAssertFalse(String(decoding: data, as: UTF8.self).contains("nonce"))
    }
}

final class SoundTrackTests: XCTestCase {
    /// Samples that count upwards, so that every one can be told from the next.
    private func buffer(_ values: Range<Int>, rate: Double = 48_000) -> AVAudioPCMBuffer {
        let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: rate, channels: 1, interleaved: true)!
        let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(values.count))!
        buffer.frameLength = AVAudioFrameCount(values.count)
        for (i, value) in values.enumerated() { buffer.int16ChannelData![0][i] = Int16(value) }
        return buffer
    }

    func testBlocksAreJoinedSampleToSample() {
        var track = SoundTrack()
        // Capture times are never exact.
        for i in 0..<10 { track.append(buffer((i * 1024)..<((i + 1) * 1024)), time: 100 + Double(i) * 1024 / 48_000 + (i.isMultiple(of: 2) ? 0.001 : 0)) }
        var all: [Int16] = []
        for i in 0..<20 { all += track.samples(from: 100.001 + Double(i) * 0.01, to: 100.001 + Double(i + 1) * 0.01) }
        XCTAssertEqual(all, (0..<9600).map(Int16.init))
    }

    func testMissingSoundBecomesSilence() {
        var track = SoundTrack()
        track.append(buffer(1..<1025), time: 10)
        track.append(buffer(1..<1025), time: 11)
        let samples = track.samples(from: 10, to: 11.01)
        XCTAssertEqual(samples.count, 48_480)
        XCTAssertEqual(samples[1023], 1024)
        XCTAssertTrue(samples[1024..<48_000].allSatisfy { $0 == 0 })
        XCTAssertEqual(samples[48_000], 1)
        XCTAssertEqual(track.samples(from: 20, to: 20.5), Array(repeating: 0, count: 24_000))
    }

    /// After a call the mixer hands over a late copy of the time that was missed.
    func testSoundThatOverlapsIsNotRepeated() {
        var track = SoundTrack()
        track.append(buffer(0..<1024), time: 10)
        track.append(buffer(5000..<6024), time: 10 + 512.0 / 48_000)
        let samples = track.samples(from: 10, to: 10 + 1536.0 / 48_000)
        XCTAssertEqual(samples[1023], 1023)
        XCTAssertEqual(samples[1024], 5512)
    }

    func testKeepsALimitedAmount() {
        var track = SoundTrack()
        for i in 0..<2000 { track.append(buffer(0..<1024), time: Double(i) * 1024 / 48_000) }
        XCTAssertLessThanOrEqual(track.end! - track.start!, SoundTrack.maxKept + 0.03)
    }

    func testAnotherMicrophoneIsConverted() {
        var track = SoundTrack()
        track.append(buffer(0..<1024), time: 0)
        for i in 0..<20 { track.append(buffer(0..<320, rate: 16_000), time: 1 + Double(i) * 0.02) }
        XCTAssertEqual(track.rate, 48_000)
        XCTAssertEqual(track.end!, 1.4, accuracy: 0.02)
    }
}

final class PhoneWarningsTests: XCTestCase {
    private let load = FilmingLoad(isLive: true, recordingBytesPerSecond: 640_000, canBeLighter: true)

    func testNothingToSay() {
        var warnings = PhoneWarnings()
        XCTAssertNil(warnings.update(PhoneReading(battery: 0.5, heat: .fair, freeBytes: 20_000_000_000), load))
        XCTAssertNil(warnings.update(PhoneReading(), load))
    }

    func testAClosedWarningStaysClosedForItsLevel() throws {
        var warnings = PhoneWarnings()
        let low = try XCTUnwrap(warnings.update(PhoneReading(battery: 0.2), load))
        XCTAssertEqual(low.kind, .battery)
        XCTAssertTrue(low.suggestsLighter)
        warnings.close(low)
        XCTAssertNil(warnings.update(PhoneReading(battery: 0.15), load))
        // Up and down around the limit is not news either.
        XCTAssertNil(warnings.update(PhoneReading(battery: 0.25), load))
        XCTAssertNil(warnings.update(PhoneReading(battery: 0.19), load))
        XCTAssertEqual(warnings.update(PhoneReading(battery: 0.1), load)?.level, 2)
        XCTAssertNil(warnings.update(PhoneReading(battery: 0.1, isCharging: true), load))
    }

    func testHeat() throws {
        var warnings = PhoneWarnings()
        let warm = try XCTUnwrap(warnings.update(PhoneReading(heat: .serious), load))
        XCTAssertEqual(warm.kind, .heat)
        XCTAssertTrue(warm.text.contains("sänkt"))
        warnings.close(warm)
        XCTAssertNil(warnings.update(PhoneReading(heat: .serious), load))
        XCTAssertEqual(warnings.update(PhoneReading(heat: .critical), load)?.level, 2)
        // Nothing is lowered when there is no broadcast to lower.
        var other = PhoneWarnings()
        XCTAssertFalse(try XCTUnwrap(other.update(PhoneReading(heat: .serious), FilmingLoad(isLive: false, recordingBytesPerSecond: 1))).text.contains("sänkt"))
    }

    func testWarnsLongBeforeThePhoneIsFull() throws {
        var warnings = PhoneWarnings()
        let minute: Int64 = 640_000 * 60
        XCTAssertNil(warnings.update(PhoneReading(freeBytes: 1_000_000_000 + 40 * minute), load))
        let early = try XCTUnwrap(warnings.update(PhoneReading(freeBytes: 1_000_000_000 + 25 * minute), load))
        XCTAssertTrue(early.text.contains("25 minuter"), early.text)
        XCTAssertFalse(warnings.isFull)
        warnings.close(early)
        XCTAssertEqual(warnings.update(PhoneReading(freeBytes: 1_000_000_000 + 5 * minute), load)?.level, 2)
        XCTAssertEqual(warnings.update(PhoneReading(freeBytes: 999_000_000), load)?.level, 3)
        XCTAssertTrue(warnings.isFull)
        // Not on and off around the limit.
        _ = warnings.update(PhoneReading(freeBytes: 1_100_000_000), load)
        XCTAssertTrue(warnings.isFull)
        _ = warnings.update(PhoneReading(freeBytes: 2_500_000_000), load)
        XCTAssertFalse(warnings.isFull)
    }

    func testTheMostUrgentFirst() throws {
        var warnings = PhoneWarnings()
        let phone = PhoneReading(battery: 0.04, heat: .serious, freeBytes: 500_000_000)
        for kind in [PhoneWarning.Kind.space, .heat, .battery] {
            let warning = try XCTUnwrap(warnings.update(phone, load))
            XCTAssertEqual(warning.kind, kind)
            warnings.close(warning)
        }
        XCTAssertNil(warnings.update(phone, load))
    }
}

final class CaptureWatchTests: XCTestCase {
    /// How many times it is started in `seconds`, when nothing ever arrives.
    private func restarts(in seconds: Double, last: Double?) -> [Double] {
        var watch = CaptureWatch(), started = 0.0, times: [Double] = []
        for now in stride(from: 0, through: seconds, by: 0.5) where watch.shouldRestart(last: last, started: started, now: now) {
            started = now
            times.append(now)
        }
        return times
    }

    func testStartsAgainWithinFiveSecondsAndThenLessOften() {
        XCTAssertEqual(restarts(in: 33, last: -60), [3, 6, 12, 22, 32])
    }

    func testLeavesWhatNeverWorkedAlone() {
        XCTAssertEqual(restarts(in: 60, last: nil), [])
    }

    func testQuietWhileEverythingArrives() {
        var watch = CaptureWatch()
        for i in 0..<100 { XCTAssertFalse(watch.shouldRestart(last: Double(i) - 0.1, started: 0, now: Double(i))) }
    }
}
