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
}
