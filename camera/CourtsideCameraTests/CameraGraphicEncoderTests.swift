import XCTest
import CoreMedia
import CoreVideo
@testable import CourtsideCamera

final class CameraGraphicEncoderTests: XCTestCase {
    func testEncodesAndInsertsSEIWithOriginalTiming() async throws {
        var pixelBuffer: CVPixelBuffer?
        XCTAssertEqual(CVPixelBufferCreate(kCFAllocatorDefault, 128, 96, kCVPixelFormatType_32BGRA, nil, &pixelBuffer), kCVReturnSuccess)
        let image = try XCTUnwrap(pixelBuffer)
        CVPixelBufferLockBaseAddress(image, [])
        memset(CVPixelBufferGetBaseAddress(image)!, 0x80, CVPixelBufferGetDataSize(image))
        CVPixelBufferUnlockBaseAddress(image, [])
        var format: CMVideoFormatDescription?
        XCTAssertEqual(CMVideoFormatDescriptionCreateForImageBuffer(allocator: kCFAllocatorDefault, imageBuffer: image, formatDescriptionOut: &format), noErr)
        let pts = CMTime(value: 12345, timescale: 600)
        var timing = CMSampleTimingInfo(duration: CMTime(value: 20, timescale: 600), presentationTimeStamp: pts, decodeTimeStamp: .invalid)
        var input: CMSampleBuffer?
        XCTAssertEqual(CMSampleBufferCreateReadyWithImageBuffer(allocator: kCFAllocatorDefault, imageBuffer: image, formatDescription: try XCTUnwrap(format), sampleTiming: &timing, sampleBufferOut: &input), noErr)
        let raw = try XCTUnwrap(input)
        let result = await CameraGraphicEncoder(bitRate: 500_000).encode(raw)
        let encoded = try XCTUnwrap(result)
        let encodedFormat = try XCTUnwrap(CMSampleBufferGetFormatDescription(encoded))
        XCTAssertEqual(CMFormatDescriptionGetMediaSubType(encodedFormat), kCMVideoCodecType_H264)
        XCTAssertEqual(CMVideoFormatDescriptionGetDimensions(encodedFormat).width, 128)
        XCTAssertEqual(CMVideoFormatDescriptionGetDimensions(encodedFormat).height, 96)
        XCTAssertEqual(CMTimeCompare(CMSampleBufferGetPresentationTimeStamp(encoded), pts), 0)
        let state = CameraScoreboardSEI.State(synced: false, away: false, home: nil, visitor: nil, period: nil, clock: nil, anchor: nil)
        let output = CameraScoreboardSample.inserting(state, into: encoded)
        XCTAssertFalse(output === encoded)
        XCTAssertEqual(CMTimeCompare(CMSampleBufferGetPresentationTimeStamp(output), pts), 0)
        XCTAssertEqual(CMTimeCompare(CMSampleBufferGetDuration(output), CMSampleBufferGetDuration(encoded)), 0)
        let block = try XCTUnwrap(CMSampleBufferGetDataBuffer(output))
        var prefix = [UInt8](repeating: 0, count: 5)
        XCTAssertEqual(CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: prefix.count, destination: &prefix), noErr)
        XCTAssertEqual(prefix[4] & 0x1f, 6)
    }
}
