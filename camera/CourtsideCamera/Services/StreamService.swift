import AVFoundation
import HaishinKit
import RTMPHaishinKit
import Network
import OSLog
import UIKit

@MainActor
final class StreamService: ObservableObject {
    @Published var isConnected = false
    /// What is wrong with the broadcast's connection, while it is.
    @Published var error: String?
    /// Nothing can be filmed. Nothing but the photographer can change that.
    @Published private(set) var cameraError: String?
    @Published var viewerCount = 0
    @Published var isMuted = false
    @Published var selectedQuality: StreamQuality = StreamQuality.saved
    @Published var isBitrateReduced = false
    @Published var isPaused = false
    /// Which pause is in progress, while `isPaused`.
    @Published var pauseType: PauseType?
    @Published var currentZoom: CGFloat = 1.0
    @Published var maxZoom: CGFloat = 1.0
    @Published private(set) var isStabilizationOn = StabilizationSetting.isOn
    /// What the camera delivers, checked a moment after every change to it.
    @Published private(set) var capture: CaptureReport?

    /// What the connection does, for the local recording's log (#273).
    enum Link { case live, lost, reduced }
    var onLink: ((Link) -> Void)?
    var graphicCapture: CameraGraphicCapture?
    var onFirstGraphicFrame: ((CameraGraphicCapture.Frame) -> Void)?
    /// Run before every connection: what the photographer did without a network
    /// has to reach the platform before the picture does (#268).
    /// Returns the address to send to, if it has changed.
    var beforeConnecting: (() async -> String?)?
    /// The local recording's quality, when it needs a larger picture than the
    /// broadcast. Used the next time a camera is connected, never in the middle.
    var recordingQuality: StreamQuality?
    /// When picture and sound last arrived, to notice when they stop (#269).
    var lastArrival: (() -> (video: Double?, audio: Double?))?

    let mixer = MediaMixer()
    private var connection: RTMPConnection?
    private var stream: RTMPStream?
    /// What the mixer feeds in place of `stream`, to start it in sync.
    private var syncedOutput: SyncedStreamOutput?
    private var currentPosition: AVCaptureDevice.Position = .back
    /// In the background, where iOS lets no app use the camera.
    private var isCameraReleased = false
    private var isMixerReady = false
    private var pendingView: MTHKView?

    // Reconnect state
    private var currentRtmpUrl: String?
    private var shouldReconnect = false
    private var reconnectTask: Task<Void, Never>?
    private var networkMonitor: NWPathMonitor?
    private var wasConnected = false
    /// Set while `connect` runs, so the network monitor, an audio interruption
    /// and the retry loop never open two connections at once.
    private var isConnecting = false
    /// Invalidates in-flight work even if a resume follows a pause immediately.
    private var generation = 0
    /// Watches the current connection's RTMP status for a dropped connection.
    private var statusTask: Task<Void, Never>?

    // Viewer count polling
    private var viewerPollTask: Task<Void, Never>?
    private var currentStreamId: String?

    // Bitrate monitoring
    private var bitrateMonitorTask: Task<Void, Never>?
    /// The phone is hot: the broadcast makes do with less (#280).
    private var isHeatLimited = false
    private var captureWatchTask: Task<Void, Never>?
    private var cameraStartedAt = LocalRecorder.now
    private var microphoneStartedAt = LocalRecorder.now

    private var captureReportTask: Task<Void, Never>?
    private static let log = Logger(subsystem: Bundle.main.bundleIdentifier ?? "CourtsideCamera", category: "camera")

    // Audio interruption observer (phone calls, alarms, etc.)
    private var interruptionObserver: NSObjectProtocol?

    func prepare() async {
        // Check camera permission
        let videoStatus = AVCaptureDevice.authorizationStatus(for: .video)
        switch videoStatus {
        case .notDetermined:
            let granted = await AVCaptureDevice.requestAccess(for: .video)
            if !granted {
                cameraError = "Kameraåtkomst nekad. Gå till Inställningar för att tillåta kameraanvändning."
                return
            }
        case .denied, .restricted:
            cameraError = "Kameraåtkomst nekad. Gå till Inställningar för att tillåta kameraanvändning."
            return
        case .authorized:
            break
        @unknown default:
            break
        }

        guard !Task.isCancelled else { return }
        // Check microphone permission
        let audioStatus = AVCaptureDevice.authorizationStatus(for: .audio)
        switch audioStatus {
        case .notDetermined:
            let granted = await AVCaptureDevice.requestAccess(for: .audio)
            if !granted {
                cameraError = "Mikrofonåtkomst nekad. Gå till Inställningar för att tillåta mikrofonanvändning."
                return
            }
        case .denied, .restricted:
            cameraError = "Mikrofonåtkomst nekad. Gå till Inställningar för att tillåta mikrofonanvändning."
            return
        case .authorized:
            break
        @unknown default:
            break
        }

        guard !Task.isCancelled else { return }
        let session = AVAudioSession.sharedInstance()
        try? session.setCategory(.playAndRecord, options: [.defaultToSpeaker, .allowBluetoothA2DP])
        try? session.setActive(true)

        selectedQuality = StreamQuality.saved
        guard let camera = await attachCamera() else {
            cameraError = "Kameran gick inte att starta. Försök igen."
            return
        }
        try? await mixer.attachAudio(AVCaptureDevice.default(for: .audio))

        // Always use landscape orientation (locked in StreamView)
        await mixer.setVideoOrientation(.landscapeRight)

        guard !Task.isCancelled else { return }
        await mixer.startRunning()
        guard !Task.isCancelled else {
            await mixer.stopRunning()
            return
        }
        reportCapture()

        // Capture zoom limits for the initial camera
        maxZoom = min(camera.activeFormat.videoMaxZoomFactor, 10.0)
        currentZoom = 1.0

        isMixerReady = true
        startCaptureWatch()
        if let pendingView {
            await mixer.addOutput(pendingView)
            self.pendingView = nil
        }

        guard !Task.isCancelled else { return }
        // Handle audio interruptions (phone calls, alarms, Siri, etc.)
        interruptionObserver = NotificationCenter.default.addObserver(
            forName: AVAudioSession.interruptionNotification,
            object: nil,
            queue: .main
        ) { [weak self] notification in
            Task { @MainActor in
                self?.handleAudioInterruption(notification)
            }
        }
    }

    // MARK: - Audio interruption handling

    private func handleAudioInterruption(_ notification: Notification) {
        guard let userInfo = notification.userInfo,
              let typeValue = userInfo[AVAudioSessionInterruptionTypeKey] as? UInt,
              let type = AVAudioSession.InterruptionType(rawValue: typeValue) else { return }

        switch type {
        case .began:
            // Audio interrupted (incoming call, alarm, etc.)
            // The RTMP stream may lose audio but HaishinKit keeps the connection alive.
            print("[StreamService] Audio interrupted")
        case .ended:
            // Interruption ended (call declined/ended, alarm dismissed)
            // Reactivate audio session so recording continues.
            let session = AVAudioSession.sharedInstance()
            try? session.setActive(true, options: .notifyOthersOnDeactivation)
            print("[StreamService] Audio interruption ended — session reactivated")
            // After a call that was answered the mixer does not take the
            // microphone back by itself.
            Task { await resumeAudio() }

            // If the RTMP connection was lost during the interruption, reconnect
            if !isConnected, let rtmpUrl = currentRtmpUrl, shouldReconnect {
                Task { await connectOrRetry(rtmpUrl: rtmpUrl) }
            }
        @unknown default:
            break
        }
    }

    func connectPreview(_ view: MTHKView) {
        if isMixerReady {
            Task { await mixer.addOutput(view) }
        } else {
            pendingView = view
        }
    }

    func start(rtmpUrl: String, streamId: String) async {
        guard cameraError == nil, !Task.isCancelled else { return }
        selectedQuality = StreamQuality.saved
        currentRtmpUrl = rtmpUrl
        currentStreamId = streamId
        shouldReconnect = true
        startNetworkMonitor()
        startViewerPolling(streamId: streamId)
        startBitrateMonitoring()
        await connectOrRetry(rtmpUrl: rtmpUrl)
    }

    /// Connect, and keep trying in the background if that fails.
    private func connectOrRetry(rtmpUrl: String) async {
        let attempt = generation
        if !(await connect(rtmpUrl: rtmpUrl)), generation == attempt {
            scheduleReconnect()
        }
    }

    /// Open a new RTMP connection and publish. Returns whether it is sending.
    /// Never runs twice at once: a second call while one is in progress waits
    /// for nothing and reports the current state.
    @discardableResult
    private func connect(rtmpUrl: String) async -> Bool {
        guard shouldReconnect, !isConnecting else { return isConnected }
        let attempt = generation
        isConnecting = true
        defer { if generation == attempt { isConnecting = false } }

        let rtmpUrl = await beforeConnecting?() ?? rtmpUrl
        // Paused or stopped in the meantime.
        guard shouldReconnect, generation == attempt else { return false }
        currentRtmpUrl = rtmpUrl

        guard let url = URL(string: rtmpUrl),
              let host = url.host,
              let port = url.port else {
            error = "Sändningens adress går inte att använda. Tryck Stopp och starta matchen igen."
            return false
        }

        let path = url.path
        let pathParts = path.split(separator: "/", maxSplits: 2)
        let publishName: String
        let appPath: String

        if pathParts.count >= 2 {
            appPath = String(pathParts.first!)
            publishName = String(pathParts.last!)
        } else {
            appPath = "live"
            publishName = String(path.dropFirst())
        }

        let connectUrl = "rtmp://\(host):\(port)/\(appPath)"

        // Clean up previous connection. Stop watching it first: closing it
        // reports "closed", which is not a drop.
        statusTask?.cancel()
        statusTask = nil
        await closeConnection()
        guard shouldReconnect, generation == attempt else { return false }

        let conn = RTMPConnection(
            fourCcList: nil,
            videoFourCcInfoMap: nil,
            audioFourCcInfoMap: nil,
            capsEx: 0
        )
        let str = RTMPStream(connection: conn)
        connection = conn
        stream = str

        // Apply quality settings and adaptive bitrate
        var videoSettings = selectedQuality.videoCodecSettings
        videoSettings.bitRate = maxVideoBitRate
        try? await str.setVideoSettings(videoSettings)
        try? await str.setAudioSettings(selectedQuality.audioCodecSettings)
        let abr = BroadcastBitRate(maximum: maxVideoBitRate)
        await str.setBitRateStrategy(abr)

        guard shouldReconnect, generation == attempt else { return false }
        graphicCapture?.resetFrames()
        let output = SyncedStreamOutput(stream: str, graphicCapture: graphicCapture, bitrate: maxVideoBitRate) { [weak self] frame in
            Task { @MainActor in
                guard let self, self.generation == attempt, self.isConnected else { return }
                self.onFirstGraphicFrame?(frame)
            }
        }
        syncedOutput = output
        await mixer.addOutput(output)

        do {
            guard shouldReconnect, generation == attempt else { return false }
            _ = try await conn.connect(connectUrl)
            await output.prime()
            guard shouldReconnect, generation == attempt else {
                try? await conn.close()
                return false
            }
            _ = try await str.publish(publishName)
            // Paused or given up while this was on its way: there is nothing to
            // send, and nothing to say about it.
            guard shouldReconnect, generation == attempt else {
                _ = try? await str.close()
                try? await conn.close()
                return false
            }
            output.publishingStarted()
            isConnected = true
            wasConnected = true
            error = nil
            onLink?(.live)
            watchStatus(of: conn)
            return true
        } catch {
            // Closed by a pause or by giving up the broadcast, which is no error.
            guard shouldReconnect, generation == attempt else { return false }
            Self.log.error("Could not connect: \(error.localizedDescription, privacy: .public)")
            isConnected = false
            self.error = "Når inte sändningen. Appen försöker igen."
            return false
        }
    }

    /// Notice when the server or the network ends the connection.
    ///
    /// The network monitor only sees the phone lose its network. A connection
    /// can also die while the phone stays online: a switch between Wi-Fi and
    /// mobile data, a reset from the server, or a long time in the background.
    /// HaishinKit then reports it as closed on the status stream, and nothing
    /// else changes, so without this the app would show LIVE and send nothing.
    private func watchStatus(of conn: RTMPConnection) {
        statusTask?.cancel()
        statusTask = Task { [weak self] in
            for await status in await conn.status {
                guard !Task.isCancelled else { return }
                self?.connectionReported(status.code, by: conn)
            }
        }
    }

    private static let droppedCodes: Set<String> = [
        RTMPConnection.Code.connectClosed.rawValue,
        RTMPConnection.Code.connectFailed.rawValue,
        RTMPConnection.Code.connectIdleTimeOut.rawValue,
        RTMPConnection.Code.connectAppshutdown.rawValue,
    ]

    private func connectionReported(_ code: String, by conn: RTMPConnection) {
        guard Self.droppedCodes.contains(code),
              conn === connection, // not one we replaced or closed ourselves
              shouldReconnect, !isConnecting else { return }
        if isConnected { onLink?(.lost) }
        isConnected = false
        error = "Sändningen avbröts — återansluter..."
        scheduleReconnect()
    }

    /// Retry until the camera sends again or the broadcast is paused or
    /// stopped. It never gives up: a match is worth waiting for.
    private func scheduleReconnect() {
        guard shouldReconnect, currentRtmpUrl != nil else { return }
        reconnectTask?.cancel()
        reconnectTask = Task {
            var attempt = 0
            while shouldReconnect, !Task.isCancelled {
                let delay = [2, 4, 8, 15][min(attempt, 3)]
                error = "Återansluter om \(delay)s..."
                try? await Task.sleep(for: .seconds(delay))
                guard shouldReconnect, !Task.isCancelled, let rtmpUrl = currentRtmpUrl else { return }
                error = "Återansluter..."
                if await connect(rtmpUrl: rtmpUrl) { return }
                attempt += 1
            }
        }
    }

    private func startNetworkMonitor() {
        networkMonitor?.cancel()
        let monitor = NWPathMonitor()
        networkMonitor = monitor
        monitor.pathUpdateHandler = { [weak self] path in
            Task { @MainActor [weak self] in
                guard let self, self.shouldReconnect else { return }
                if path.status == .satisfied && !self.isConnected && self.wasConnected {
                    self.reconnectTask?.cancel()
                    if let url = self.currentRtmpUrl {
                        self.error = "Nätverket tillbaka — återansluter..."
                        await self.connectOrRetry(rtmpUrl: url)
                    }
                } else if path.status != .satisfied && self.isConnected {
                    self.isConnected = false
                    self.onLink?(.lost)
                    self.error = "Nätverksanslutning förlorad"
                }
            }
        }
        monitor.start(queue: DispatchQueue(label: "network-monitor"))
    }

    private func startViewerPolling(streamId: String) {
        viewerPollTask?.cancel()
        viewerPollTask = Task {
            while !Task.isCancelled {
                if let status = try? await APIService.shared.getStream(id: streamId) {
                    guard !Task.isCancelled else { return }
                    viewerCount = status.viewers
                    if status.status == "stopped" && shouldReconnect {
                        // The server has ended this broadcast (after a long
                        // time without the camera). Sending more goes nowhere.
                        shouldReconnect = false
                        reconnectTask?.cancel()
                        isConnected = false
                        error = "Sändningen har avslutats på servern. Tryck Stopp och starta en ny."
                    }
                }
                try? await Task.sleep(for: .seconds(10))
            }
        }
    }

    func stop() async {
        currentStreamId = nil
        currentRtmpUrl = nil
        viewerPollTask?.cancel()
        viewerPollTask = nil
        networkMonitor?.cancel()
        networkMonitor = nil
        await disconnect()
    }

    /// Pause just the broadcast. Keep the camera and viewer polling running.
    func pauseStream(type: PauseType) async {
        isPaused = true
        pauseType = type
        await disconnect()
    }

    private func disconnect() async {
        generation += 1
        isConnecting = false
        shouldReconnect = false
        reconnectTask?.cancel()
        reconnectTask = nil
        statusTask?.cancel()
        statusTask = nil
        bitrateMonitorTask?.cancel()
        bitrateMonitorTask = nil
        isBitrateReduced = false
        isConnected = false
        error = nil
        await closeConnection()
    }

    private func closeConnection() async {
        // Stop forwarding samples synchronously. Keep the old objects local
        // so a slow close cannot tear down a new connection after a resume.
        let output = syncedOutput
        let oldStream = stream
        let oldConnection = connection
        syncedOutput = nil
        connection = nil
        stream = nil
        if let output {
            output.finish()
            await mixer.removeOutput(output)
        }
        guard oldConnection != nil || oldStream != nil else { return }
        _ = await firstResult(within: 3) {
            if let oldStream { _ = try? await oldStream.close() }
            try? await oldConnection?.close()
        }
    }

    /// Resume the RTMP stream after a pause, reconnecting with a new RTMP URL.
    func resumeStream(rtmpUrl: String) async {
        guard currentStreamId != nil, cameraError == nil, !Task.isCancelled else { return }
        let attempt = generation
        isPaused = false
        pauseType = nil
        currentRtmpUrl = rtmpUrl
        shouldReconnect = true
        // Defensive: if the app was backgrounded during the pause, the audio
        // session and microphone route may be inactive. Re-activate BEFORE the
        // RTMP publish so the first segments contain audio. If the scenePhase
        // handler already re-attached audio this is a safe no-op.
        await resumeAudio()
        guard shouldReconnect, generation == attempt else { return }
        startBitrateMonitoring()
        await connectOrRetry(rtmpUrl: rtmpUrl)
    }

    private func startBitrateMonitoring() {
        bitrateMonitorTask?.cancel()
        bitrateMonitorTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(3))
                guard !Task.isCancelled, let self, shouldReconnect else { return }
                guard let stream else { continue }
                // A bad network shows in either: fewer bits or fewer frames.
                let settings = await stream.videoSettings
                let isReduced = settings.bitRate < selectedQuality.videoBitRate || settings.frameInterval > 0
                guard !Task.isCancelled, isReduced != isBitrateReduced else { continue }
                isBitrateReduced = isReduced
                if isReduced { onLink?(.reduced) }
            }
        }
    }

    private var maxVideoBitRate: Int {
        isHeatLimited ? selectedQuality.videoBitRate * 6 / 10 : selectedQuality.videoBitRate
    }

    /// Lowers the broadcast's bitrate while the phone is hot, without a new
    /// connection, so that the local recording can keep its quality.
    func setHeatLimited(_ limited: Bool) async {
        guard limited != isHeatLimited else { return }
        isHeatLimited = limited
        guard let stream else { return }
        await stream.setBitRateStrategy(BroadcastBitRate(maximum: maxVideoBitRate))
        // The way up again is left to the strategy, which goes a step at a time.
        guard limited else { return }
        var settings = await stream.videoSettings
        settings.bitRate = min(settings.bitRate, maxVideoBitRate)
        try? await stream.setVideoSettings(settings)
    }

    // MARK: - Without a broadcast

    /// A pause or a resumed match when nothing is sent: only the screen changes.
    func setPaused(_ type: PauseType?) async {
        isPaused = type != nil
        pauseType = type
        if type == nil { await resumeAudio() }
    }

    func toggleMute() async {
        isMuted.toggle()
        var settings = await mixer.audioMixerSettings
        // The mixer recreates tracks on a microphone format change. Mute
        // its shared output instead, even before the first track exists.
        settings.isMuted = isMuted
        await mixer.setAudioMixerSettings(settings)
    }

    func switchCamera() async {
        let newPosition: AVCaptureDevice.Position = currentPosition == .back ? .front : .back
        currentPosition = newPosition
        let device = await attachCamera()
        // Reset zoom for new camera
        if let device {
            maxZoom = min(device.activeFormat.videoMaxZoomFactor, 10.0)
            currentZoom = 1.0
        }
    }

    // MARK: - Camera

    /// Connects the camera in use to the mixer, with the resolution of the
    /// chosen quality and the stabilization setting. Connecting it any other
    /// way loses both: they belong to the connection, not to the camera.
    @discardableResult
    private func attachCamera() async -> AVCaptureDevice? {
        guard !isCameraReleased,
              let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: currentPosition) else {
            try? await mixer.attachVideo(nil, track: 0)
            return nil
        }
        do {
            // The broadcast scales a larger picture down to its own size.
            let quality = recordingQuality?.requires1080p == true ? StreamQuality.high : selectedQuality
            try await mixer.useCamera(device, preset: quality.capturePreset(for: device), stabilization: wantedStabilization)
        } catch {
            Self.log.error("Could not attach the camera: \(error.localizedDescription, privacy: .public)")
            return nil
        }
        reportCapture()
        return device
    }

    /// Turns stabilization on or off, also in the middle of a broadcast. The
    /// picture may freeze for a moment; the connection and the timestamps are
    /// not affected.
    func setStabilization(_ on: Bool) async {
        StabilizationSetting.isOn = on
        isStabilizationOn = on
        await applyStabilization()
    }

    #if DEBUG
    func setStabilizationTestMode(_ mode: StabilizationMode) async {
        StabilizationSetting.mode = mode
        await applyStabilization()
    }
    #endif

    private var wantedStabilization: StabilizationMode? {
        isStabilizationOn ? StabilizationSetting.mode : nil
    }

    private func applyStabilization() async {
        await mixer.stabilize(wantedStabilization)
        reportCapture()
    }

    /// What the camera was asked for and what it does.
    struct CaptureReport {
        var size: CMVideoDimensions?
        let requested: AVCaptureVideoStabilizationMode
        let active: AVCaptureVideoStabilizationMode

        var sizeName: String { size.map { "\($0.width)x\($0.height)" } ?? "no picture yet" }
    }

    /// Reads back what the camera does once it has settled, for the log and
    /// the panel.
    private func reportCapture() {
        captureReportTask?.cancel()
        capture = nil // says nothing about the new setting
        captureReportTask = Task {
            try? await Task.sleep(for: .seconds(1.5))
            guard !Task.isCancelled else { return }
            let report = await readCapture()
            guard !Task.isCancelled else { return }
            capture = report
            guard let report else { return }
            let camera = currentPosition == .back ? "back" : "front"
            let quality = selectedQuality.rawValue
            Self.log.notice("\(camera, privacy: .public) camera, quality \(quality, privacy: .public): \(report.sizeName, privacy: .public), stabilization \(report.active.name, privacy: .public), asked for \(report.requested.name, privacy: .public)")
        }
    }

    private func readCapture() async -> CaptureReport? {
        let result = OSAllocatedUnfairLock<CaptureReport?>(initialState: nil)
        try? await mixer.configuration(video: 0) { unit in
            guard let connection = unit.output?.connections.first else { return }
            let report = CaptureReport(
                requested: unit.preferredVideoStabilizationMode,
                active: connection.activeVideoStabilizationMode
            )
            result.withLock { $0 = report }
        }
        var report = result.withLock { $0 }
        report?.size = await mixer.videoInputFormats[0].map(CMVideoFormatDescriptionGetDimensions)
        return report
    }

    // MARK: - Zoom

    func setZoom(_ factor: CGFloat) {
        guard let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: currentPosition) else { return }
        let clamped = min(max(factor, 1.0), maxZoom)
        do {
            try device.lockForConfiguration()
            device.videoZoomFactor = clamped
            device.unlockForConfiguration()
            currentZoom = clamped
        } catch {
            print("[StreamService] Zoom error: \(error)")
        }
    }

    func zoomIn() {
        setZoom(currentZoom * 1.25)
    }

    func zoomOut() {
        setZoom(currentZoom / 1.25)
    }

    func pauseVideo() async {
        isCameraReleased = true
        try? await mixer.attachVideo(nil, track: 0)
    }

    func resumeVideo() async {
        isCameraReleased = false
        cameraStartedAt = LocalRecorder.now
        await attachCamera()
        // Re-apply zoom — attaching resets the device to 1.0x
        if currentZoom > 1.0 {
            setZoom(currentZoom)
        }
    }

    /// Reactivate the audio session and re-attach the microphone to the mixer.
    /// iOS deactivates AVAudioSession and releases the capture audio route when the
    /// app is backgrounded. Unlike real interruptions (calls, Siri) this does NOT
    /// fire AVAudioSession.interruptionNotification, so we must handle it ourselves
    /// from the scenePhase .active transition and defensively before resuming RTMP.
    func resumeAudio() async {
        microphoneStartedAt = LocalRecorder.now
        let session = AVAudioSession.sharedInstance()
        try? session.setCategory(.playAndRecord, options: [.defaultToSpeaker, .allowBluetoothA2DP])
        try? session.setActive(true, options: .notifyOthersOnDeactivation)
        // Re-attach the microphone. Safe to call even if still attached — HaishinKit
        // swaps the input device if one was already set.
        try? await mixer.attachAudio(AVCaptureDevice.default(for: .audio))
    }

    /// Starts the camera or the microphone again when nothing has come from it
    /// for a few seconds, as after a call that was answered.
    private func startCaptureWatch() {
        captureWatchTask?.cancel()
        captureWatchTask = Task { [weak self] in
            var camera = CaptureWatch(), microphone = CaptureWatch()
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(0.5))
                guard !Task.isCancelled, let self else { return }
                guard !isCameraReleased, UIApplication.shared.applicationState == .active,
                      let last = lastArrival?() else { continue }
                let now = LocalRecorder.now
                if camera.shouldRestart(last: last.video, started: cameraStartedAt, now: now) {
                    Self.log.notice("No picture: starting the camera again")
                    await resumeVideo()
                }
                if microphone.shouldRestart(last: last.audio, started: microphoneStartedAt, now: now) {
                    microphoneStartedAt = now
                    // Fails while a call is going on, and then the call keeps the microphone.
                    guard (try? AVAudioSession.sharedInstance().setActive(true)) != nil else { continue }
                    Self.log.notice("No sound: starting the microphone again")
                    await resumeAudio()
                }
            }
        }
    }

    func cleanup() async {
        captureWatchTask?.cancel()
        if let observer = interruptionObserver {
            NotificationCenter.default.removeObserver(observer)
            interruptionObserver = nil
        }
        captureReportTask?.cancel()
        await stop()
        await mixer.stopRunning()
    }
}

private extension MediaMixer {
    /// Connects a camera with its resolution and stabilization. One call to the
    /// mixer, so that two camera changes in quick succession cannot mix.
    func useCamera(
        _ device: AVCaptureDevice,
        preset: AVCaptureSession.Preset,
        stabilization: StabilizationMode?
    ) async throws {
        if sessionPreset != preset {
            // The session refuses a resolution that the connected camera
            // lacks, and a camera that lacks the session's resolution.
            try await attachVideo(nil, track: 0)
            setSessionPreset(preset)
        }
        try await attachVideo(device, track: 0)
        stabilize(stabilization)
    }

    /// Does nothing without a camera, as in the background: it is then applied
    /// when the camera comes back.
    func stabilize(_ wanted: StabilizationMode?) {
        try? configuration(video: 0) { unit in
            // What is supported depends on the resolution, so this has to come
            // after the camera has been connected.
            let format = unit.device?.activeFormat
            let mode = wanted?.best { format?.isVideoStabilizationModeSupported($0) == true } ?? .off
            if unit.preferredVideoStabilizationMode != mode {
                unit.preferredVideoStabilizationMode = mode
            }
        }
    }
}
