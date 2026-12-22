import Foundation

/// Offline probe only. Insert before the associated picture; no live stream is modified.
/// HaishinKit 2.2.5 (dc880cb), RTMPStream.append(CMSampleBuffer), accepts
/// compressed video and constructs an RTMPVideoMessage directly. This is a
/// candidate injection point, not evidence that an SEI survives the chain.
/// A physical iPhone, isolated receiver and HLS inspection are still required;
/// no stream integration should be enabled before that experiment.
enum CameraScoreboardSEI {
    static let uuid: [UInt8] = [0xec, 0x09, 0x4d, 0x3c, 0xc3, 0x2f, 0x5d, 0xaa, 0x93, 0x3b, 0x7e, 0xd9, 0x11, 0x7a, 0x5c, 0x7e]

    struct Figure: Encodable {
        let value: Int
        let ageMilliseconds: Int
        func encode(to encoder: Encoder) throws {
            var c = encoder.unkeyedContainer()
            try c.encode(value); try c.encode(ageMilliseconds)
        }
    }
    struct Clock: Encodable {
        let hundredths: Int
        let direction: Int
        let step: Int
        let ageMilliseconds: Int
        func encode(to encoder: Encoder) throws {
            var c = encoder.unkeyedContainer()
            try c.encode(hundredths); try c.encode(direction)
            try c.encode(step); try c.encode(ageMilliseconds)
        }
    }
    /// nil anchor omits m; .some(nil) explicitly reports an unknown anchor.
    struct State: Encodable {
        let synced: Bool
        let away: Bool
        let home: Figure?
        let visitor: Figure?
        let period: Figure?
        let clock: Clock?
        let anchor: Int??
        enum CodingKeys: String, CodingKey { case v, s, f, h, b, p, k, m }
        func encode(to encoder: Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(1, forKey: .v); try c.encode(synced ? 1 : 0, forKey: .s)
            try c.encode(away ? 1 : 0, forKey: .f)
            try c.encode(home, forKey: .h); try c.encode(visitor, forKey: .b)
            try c.encode(period, forKey: .p); try c.encode(clock, forKey: .k)
            if let anchor = anchor { try c.encode(anchor, forKey: .m) }
        }
    }
    enum ProbeError: Error { case payloadTooLarge }
    /// Annex B start code, NAL header, escaped RBSP and trailing bits.
    static func annexB(_ state: State) throws -> Data {
        let json = try JSONEncoder().encode(state)
        let body = uuid + json
        guard body.count <= 512 else { throw ProbeError.payloadTooLarge }
        var rbsp: [UInt8] = [5]
        var size = body.count
        while size >= 255 { rbsp.append(255); size -= 255 }
        rbsp.append(UInt8(size)); rbsp.append(contentsOf: body); rbsp.append(0x80)
        var escaped: [UInt8] = []
        var zeros = 0
        for byte in rbsp {
            if zeros >= 2 && byte <= 3 { escaped.append(3); zeros = 0 }
            escaped.append(byte)
            zeros = byte == 0 ? zeros + 1 : 0
        }
        return Data([0, 0, 0, 1, 6] + escaped)
    }
    enum AccessUnitError: Error { case invalidLengthSize, malformedAccessUnit, nalTooLarge }

    /// Inserts the SEI into a validated AVCC access unit. The caller owns timing:
    /// construct the state using this access unit's presentation timestamp.
    static func avcc(_ accessUnit: Data, lengthSize: Int, state: State) throws -> Data {
        guard (1...4).contains(lengthSize) else { throw AccessUnitError.invalidLengthSize }
        let bytes = [UInt8](accessUnit)
        var offset = 0
        while offset < bytes.count {
            guard bytes.count - offset >= lengthSize else { throw AccessUnitError.malformedAccessUnit }
            var length = 0
            for byte in bytes[offset..<(offset + lengthSize)] { length = (length << 8) | Int(byte) }
            offset += lengthSize
            guard length > 0, length <= bytes.count - offset else { throw AccessUnitError.malformedAccessUnit }
            offset += length
        }
        guard !bytes.isEmpty else { throw AccessUnitError.malformedAccessUnit }
        let nal = [UInt8](try annexB(state).dropFirst(4))
        let maxLength = (UInt64(1) << (lengthSize * 8)) - 1
        guard UInt64(nal.count) <= maxLength else { throw AccessUnitError.nalTooLarge }
        var result = Data()
        for shift in (0..<lengthSize).reversed() { result.append(UInt8((nal.count >> (shift * 8)) & 255)) }
        result.append(contentsOf: nal)
        result.append(accessUnit)
        return result
    }

}
