import CoreMedia
import VideoToolbox

/// Serial H.264 encoder that reuses its session until the image dimensions change.
final class CameraGraphicEncoder {
    private let bitRate: Int
    private let queue = DispatchQueue(label: "CameraGraphicEncoder")
    private var session: VTCompressionSession?
    private var dimensions: (Int, Int)?

    init(bitRate: Int) { self.bitRate = bitRate }

    deinit {
        if let session { VTCompressionSessionInvalidate(session) }
    }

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
                queue.async { [self] in
                    guard !result.finished else { return }
                    let width = CVPixelBufferGetWidth(image), height = CVPixelBufferGetHeight(image)
                    if dimensions?.0 != width || dimensions?.1 != height {
                        if let session { VTCompressionSessionInvalidate(session) }
                        session = nil
                        dimensions = nil
                    }
                    if session == nil {
                        var created: VTCompressionSession?
                        let status = VTCompressionSessionCreate(
                            allocator: kCFAllocatorDefault, width: Int32(width), height: Int32(height),
                            codecType: kCMVideoCodecType_H264, encoderSpecification: nil,
                            imageBufferAttributes: nil, compressedDataAllocator: nil,
                            outputCallback: { _, frameRefcon, status, flags, sample in
                                guard let frameRefcon else { return }
                                let gate = Unmanaged<ResultGate>.fromOpaque(frameRefcon).takeUnretainedValue()
                                gate.finish(status == noErr && !flags.contains(.frameDropped) ? sample : nil)
                            }, refcon: nil, compressionSessionOut: &created)
                        guard status == noErr, let created else { result.finish(nil); return }
                        guard VTSessionSetProperty(created, key: kVTCompressionPropertyKey_RealTime, value: kCFBooleanTrue) == noErr,
                              VTSessionSetProperty(created, key: kVTCompressionPropertyKey_AllowFrameReordering, value: kCFBooleanFalse) == noErr,
                              VTSessionSetProperty(created, key: kVTCompressionPropertyKey_AverageBitRate, value: bitRate as CFNumber) == noErr,
                              VTCompressionSessionPrepareToEncodeFrames(created) == noErr else {
                            VTCompressionSessionInvalidate(created); result.finish(nil); return
                        }
                        session = created
                        dimensions = (width, height)
                    }
                    guard !result.finished, let session else { return }
                    let status = VTCompressionSessionEncodeFrame(session, imageBuffer: image,
                        presentationTimeStamp: CMSampleBufferGetPresentationTimeStamp(input),
                        duration: CMSampleBufferGetDuration(input), frameProperties: nil,
                        sourceFrameRefcon: Unmanaged.passUnretained(result).toOpaque(), infoFlagsOut: nil)
                    let completed = status == noErr ? VTCompressionSessionCompleteFrames(session, untilPresentationTimeStamp: .invalid) : status
                    if completed != noErr {
                        VTCompressionSessionInvalidate(session)
                        self.session = nil
                        dimensions = nil
                    }
                    // CompleteFrames (or invalidation on error) drains callbacks before the gate is released.
                    withExtendedLifetime(result) { result.finish(nil) }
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
