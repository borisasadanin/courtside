import XCTest
import CoreMedia
@testable import CourtsideCamera

final class CameraScoreboardSampleTests: XCTestCase {
    func testUnsupportedSyntheticSampleReturnsOriginal() throws {
        var block: CMBlockBuffer?
        XCTAssertEqual(CMBlockBufferCreateWithMemoryBlock(allocator: kCFAllocatorDefault, memoryBlock: nil, blockLength: 4, blockAllocator: kCFAllocatorDefault, customBlockSource: nil, offsetToData: 0, dataLength: 4, flags: 0, blockBufferOut: &block), noErr)
        var sample: CMSampleBuffer?
        var size = 4
        XCTAssertEqual(CMSampleBufferCreateReady(allocator: kCFAllocatorDefault, dataBuffer: try XCTUnwrap(block), formatDescription: nil, sampleCount: 1, sampleTimingEntryCount: 0, sampleTimingArray: nil, sampleSizeEntryCount: 1, sampleSizeArray: &size, sampleBufferOut: &sample), noErr)
        let original = try XCTUnwrap(sample)
        let state = CameraScoreboardSEI.State(synced: false, away: false, home: nil, visitor: nil, period: nil, clock: nil, anchor: nil)
        XCTAssertTrue(CameraScoreboardSample.inserting(state, into: original) === original)
    }
}
