import Foundation
import CoreMedia

/// Offline adapter; failures leave the original sample untouched.
enum CameraScoreboardSample {
    static func inserting(_ state: CameraScoreboardSEI.State, into sample: CMSampleBuffer) -> CMSampleBuffer {
        guard CMSampleBufferDataIsReady(sample), CMSampleBufferGetNumSamples(sample) == 1,
              let format = CMSampleBufferGetFormatDescription(sample),
              CMFormatDescriptionGetMediaSubType(format) == kCMVideoCodecType_H264,
              let block = CMSampleBufferGetDataBuffer(sample) else { return sample }
        var lengthSize: Int32 = 0
        guard CMVideoFormatDescriptionGetH264ParameterSetAtIndex(format, parameterSetIndex: 0, parameterSetPointerOut: nil, parameterSetSizeOut: nil, parameterSetCountOut: nil, nalUnitHeaderLengthOut: &lengthSize) == noErr else { return sample }
        let count = CMBlockBufferGetDataLength(block)
        guard count > 0 else { return sample }
        var bytes = Data(count: count)
        let readStatus = bytes.withUnsafeMutableBytes { raw in
            CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: count, destination: raw.baseAddress!)
        }
        guard readStatus == noErr, let encoded = try? CameraScoreboardSEI.avcc(bytes, lengthSize: Int(lengthSize), state: state) else { return sample }
        var outputBlock: CMBlockBuffer?
        guard CMBlockBufferCreateWithMemoryBlock(allocator: kCFAllocatorDefault, memoryBlock: nil, blockLength: encoded.count, blockAllocator: kCFAllocatorDefault, customBlockSource: nil, offsetToData: 0, dataLength: encoded.count, flags: 0, blockBufferOut: &outputBlock) == noErr, let outputBlock else { return sample }
        let writeStatus = encoded.withUnsafeBytes { raw in
            CMBlockBufferReplaceDataBytes(with: raw.baseAddress!, blockBuffer: outputBlock, offsetIntoDestination: 0, dataLength: encoded.count)
        }
        guard writeStatus == noErr else { return sample }
        var timing = CMSampleTimingInfo()
        guard CMSampleBufferGetSampleTimingInfo(sample, at: 0, timingInfoOut: &timing) == noErr else { return sample }
        var size = encoded.count
        var output: CMSampleBuffer?
        guard CMSampleBufferCreateReady(allocator: kCFAllocatorDefault, dataBuffer: outputBlock, formatDescription: format, sampleCount: 1, sampleTimingEntryCount: 1, sampleTimingArray: &timing, sampleSizeEntryCount: 1, sampleSizeArray: &size, sampleBufferOut: &output) == noErr, let output else { return sample }
        CMPropagateAttachments(sample, destination: output)
        if let source = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [NSDictionary],
           let destination = CMSampleBufferGetSampleAttachmentsArray(output, createIfNecessary: true) as? [NSMutableDictionary],
           let src = source.first, let dst = destination.first {
            dst.addEntries(from: src as! [AnyHashable: Any])
        }
        return output
    }
}
