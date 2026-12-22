import CoreMedia
import VideoToolbox

/// Isolated, per-frame H.264 experiment. Each call creates a session and therefore
/// produces an independent frame; this is not intended as a production stream encoder.
/// Invalid input, encoder errors, cancellation, or a two-second timeout return nil.
final class CameraGraphicEncoder {
    private let bitRate: Int

    init(bitRate: Int) { self.bitRate = bitRate }

    func encode(_ input: CMSampleBuffer) async -> CMSampleBuffer? {
        guard bitRate > 0, CMSampleBufferDataIsReady(input),
              CMSampleBufferGetNumSamples(input) == 1,
              let image = CMSampleBufferGetImageBuffer(input),
              CMSampleBufferGetPresentationTimeStamp(input).isValid else { return nil }
        let result = ResultGate()
        return await withTaskCancellationHandler {
            await withCheckedContinuation { continuation in
                result.install(continuation)
                DispatchQueue.global(qos: .userInitiated).asyncAfter(deadline: .now() + 2) {
                    result.finish(nil)
                }
                DispatchQueue.global(qos: .userInitiated).async { [bitRate] in
                    guard !result.finished else { return }
                    var session: VTCompressionSession?
                    let status = VTCompressionSessionCreate(
                        allocator: kCFAllocatorDefault,
                        width: Int32(CVPixelBufferGetWidth(image)), height: Int32(CVPixelBufferGetHeight(image)),
                        codecType: kCMVideoCodecType_H264, encoderSpecification: nil,
                        imageBufferAttributes: nil, compressedDataAllocator: nil,
                        outputCallback: { refcon, _, status, flags, sample in
                            guard let refcon else { return }
                            let gate = Unmanaged<ResultGate>.fromOpaque(refcon).takeUnretainedValue()
                            gate.finish(status == noErr && !flags.contains(.frameDropped) ? sample : nil)
                        }, refcon: Unmanaged.passUnretained(result).toOpaque(), compressionSessionOut: &session)
                    guard status == noErr, let session else { result.finish(nil); return }
                    defer { VTCompressionSessionInvalidate(session) }
                    guard VTSessionSetProperty(session, key: kVTCompressionPropertyKey_RealTime, value: kCFBooleanTrue) == noErr,
                          VTSessionSetProperty(session, key: kVTCompressionPropertyKey_AllowFrameReordering, value: kCFBooleanFalse) == noErr,
                          VTSessionSetProperty(session, key: kVTCompressionPropertyKey_AverageBitRate, value: bitRate as CFNumber) == noErr,
                          VTCompressionSessionPrepareToEncodeFrames(session) == noErr,
                          !result.finished else { result.finish(nil); return }
                    let encodeStatus = VTCompressionSessionEncodeFrame(session, imageBuffer: image,
                        presentationTimeStamp: CMSampleBufferGetPresentationTimeStamp(input),
                        duration: CMSampleBufferGetDuration(input), frameProperties: nil,
                        sourceFrameRefcon: nil, infoFlagsOut: nil)
                    guard encodeStatus == noErr else { result.finish(nil); return }
                    guard VTCompressionSessionCompleteFrames(session, untilPresentationTimeStamp: .invalid) == noErr else {
                        result.finish(nil); return
                    }
                    result.finish(nil)
                }
            }
        } onCancel: { result.finish(nil) }
    }
}

private final class ResultGate {
    private let lock = NSLock()
    private var continuation: CheckedContinuation<CMSampleBuffer?, Never>?
    private var done = false
    var finished: Bool { lock.lock(); defer { lock.unlock() }; return done }
    func install(_ continuation: CheckedContinuation<CMSampleBuffer?, Never>) {
        lock.lock()
        if done { lock.unlock(); continuation.resume(returning: nil); return }
        self.continuation = continuation
        lock.unlock()
    }
    func finish(_ sample: CMSampleBuffer?) {
        lock.lock()
        guard !done else { lock.unlock(); return }
        done = true
        let continuation = self.continuation
        self.continuation = nil
        lock.unlock()
        continuation?.resume(returning: sample)
    }
}
