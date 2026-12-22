import XCTest
@testable import CourtsideCamera

final class CameraScoreboardSEITests: XCTestCase {
    func testPayloadAndAnchors() throws {
        for anchor: Int?? in [nil, .some(nil), .some(1234)] {
            let state = CameraScoreboardSEI.State(synced: true, away: false, home: .init(value: 0, ageMilliseconds: 10), visitor: nil, period: nil, clock: nil, anchor: anchor)
            let bytes = [UInt8](try CameraScoreboardSEI.annexB(state))
            XCTAssertEqual(Array(bytes.prefix(6)), [0, 0, 0, 1, 6, 5])
            let size = Int(bytes[6])
            XCTAssertEqual(Array(bytes[7..<23]), CameraScoreboardSEI.uuid)
            let object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(bytes[23..<(7 + size)])) as? [String: Any])
            XCTAssertEqual(object["h"] as? [Int], [0, 10])
            XCTAssertTrue(object["b"] is NSNull)
            if anchor == nil { XCTAssertNil(object["m"]) }
            else if anchor! == nil { XCTAssertTrue(object["m"] is NSNull) }
            else { XCTAssertEqual(object["m"] as? Int, 1234) }
            XCTAssertEqual(bytes.last, 0x80)
        }
    }
    func testAVCCInsertionAndMalformedInput() throws {
        let state = CameraScoreboardSEI.State(synced: true, away: false, home: nil, visitor: nil, period: nil, clock: nil, anchor: .some(1000))
        let frame = Data([0, 0, 0, 2, 0x65, 0x88])
        let result = [UInt8](try CameraScoreboardSEI.avcc(frame, lengthSize: 4, state: state))
        let length = result.prefix(4).reduce(0) { ($0 << 8) | Int($1) }
        XCTAssertEqual(result[4], 6)
        XCTAssertEqual(Data(result.suffix(frame.count)), frame)
        XCTAssertEqual(length, result.count - frame.count - 4)
        XCTAssertThrowsError(try CameraScoreboardSEI.avcc(Data([0, 0, 0, 4, 1]), lengthSize: 4, state: state))
        XCTAssertThrowsError(try CameraScoreboardSEI.avcc(Data(), lengthSize: 4, state: state))
        XCTAssertThrowsError(try CameraScoreboardSEI.avcc(frame, lengthSize: 0, state: state))
    }

}
