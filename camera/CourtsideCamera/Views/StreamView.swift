import SwiftUI
import HaishinKit

struct CameraPreview: UIViewRepresentable {
    let service: StreamService

    func makeCoordinator() -> Coordinator {
        Coordinator(service: service)
    }

    func makeUIView(context: Context) -> MTHKView {
        let view = MTHKView(frame: .zero)
        view.videoGravity = .resizeAspectFill
        view.isUserInteractionEnabled = true
        context.coordinator.view = view

        let pinch = UIPinchGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.handlePinch(_:)))
        view.addGestureRecognizer(pinch)

        service.connectPreview(view)
        return view
    }

    func updateUIView(_ uiView: MTHKView, context: Context) {}

    static func dismantleUIView(_ uiView: MTHKView, coordinator: Coordinator) {
        coordinator.view = nil
    }

    @MainActor
    class Coordinator {
        var view: MTHKView?
        let service: StreamService
        private var zoomAtStart: CGFloat = 1.0

        init(service: StreamService) {
            self.service = service
        }

        @objc func handlePinch(_ gesture: UIPinchGestureRecognizer) {
            switch gesture.state {
            case .began:
                zoomAtStart = service.currentZoom
            case .changed:
                let newZoom = zoomAtStart * gesture.scale
                service.setZoom(newZoom)
            default:
                break
            }
        }
    }
}

struct StreamView: View {
    /// Called once filming has ended, with the match when its result should be asked for.
    let onStop: (FinishedMatch?) -> Void
    /// What others need to know while the match goes on.
    enum Change {
        /// There is a recording of the match on the phone, with this id.
        case recording(String)
        /// Paused, or going on again.
        case paused(PauseType?)
        /// The broadcast is being switched off, and the match goes on being
        /// recorded (#301). Told before the platform is.
        case broadcastEnded
        /// The platform has been asked to end it, so the viewers can be told
        /// that the rest comes afterwards.
        case recordingOnly(MatchSession, recordingId: String)
    }
    let onChange: (Change) -> Void

    @StateObject private var service: StreamService
    /// Also holds the match: `session`.
    @StateObject private var recording: MatchRecording
    @StateObject private var conditions: FilmingConditions
    @State private var isStopping = false
    /// The pause being requested, while the request is in flight.
    @State private var pausing: PauseType?
    @State private var isResuming = false
    @State private var resumeTask: Task<Void, Never>?
    @State private var startTask: Task<Void, Never>?
    @State private var showStopConfirmation = false
    /// What the confirmation toast says while it shows.
    @State private var clipConfirmation: String?
    /// A star press waiting for the team to be chosen (#53).
    @State private var pendingClip: PendingClip?
    @StateObject private var star = StarCooldown()
    /// What the platform has refused, for a few seconds.
    @State private var refusal: String?
    @State private var showPicturePanel = false
    @State private var elapsedTime: TimeInterval = 0
    @State private var timerTask: Task<Void, Never>?
    @State private var timerStartedOnce = false
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @Environment(\.scenePhase) private var scenePhase
    @StateObject private var club = Club.shared
    @StateObject private var pi = CameraPiConnection()
    @State private var lastRecordedPiTime: TimeInterval?

    private var isCompact: Bool { verticalSizeClass == .compact }

    /// A match to broadcast or only record, new or gone on with. Needs no
    /// network when the session has no stream. What follows the session is for tests.
    init(
        session: MatchSession,
        service: StreamService? = nil,
        recording: MatchRecording? = nil,
        conditions: FilmingConditions? = nil,
        showsPanel: Bool = false,
        onChange: @escaping (Change) -> Void = { _ in },
        onStop: @escaping (FinishedMatch?) -> Void
    ) {
        _service = StateObject(wrappedValue: service ?? StreamService())
        _recording = StateObject(wrappedValue: recording ?? MatchRecording(
            // A platform that cannot take a recording would only leave it here.
            session: session, choice: Club.shared.supportsRecordings ? RecordingSettings.choice : .off
        ))
        _conditions = StateObject(wrappedValue: conditions ?? FilmingConditions())
        _showPicturePanel = State(initialValue: showsPanel && Club.shared.supportsRecordings)
        self.onChange = onChange
        self.onStop = onStop
    }

    private var isLive: Bool { !recording.session.isRecordingOnly }
    /// Whether what happens on the court reaches anyone, now or later.
    private var isFilming: Bool { service.isConnected || recording.isRecording }

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()

            // Camera preview
            CameraPreview(service: service)
                .ignoresSafeArea()

            // Overlay controls
            VStack {
                // Top bar: LIVE badge + viewers + camera switch
                HStack {
                    // LIVE badge
                    Text(badge)
                        .font(.caption.bold())
                        .tracking(1)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .background(service.isPaused ? pauseColor(service.pauseType ?? .period) : (isOnAir ? Color.red : Color.gray))
                        .foregroundColor(service.isPaused ? pauseTextColor(service.pauseType ?? .period) : .white)
                        .cornerRadius(4)
                        .opacity(isOnAir || service.isPaused ? 1 : 0.6)

                    // Broadcast timer
                    if isFilming || service.isPaused {
                        Text(formatElapsed(elapsedTime))
                            .font(.caption.monospacedDigit())
                            .foregroundColor(.white.opacity(0.8))
                    }

                    // Quality badge
                    if service.isConnected {
                        HStack(spacing: 3) {
                            Image(systemName: service.isBitrateReduced
                                ? "exclamationmark.triangle.fill"
                                : "antenna.radiowaves.left.and.right")
                                .font(.caption2)
                            Text(service.selectedQuality.shortLabel)
                                .font(.caption2.bold())
                        }
                        .padding(.horizontal, 8)
                        .padding(.vertical, 5)
                        .background {
                            if service.isBitrateReduced {
                                Color.orange.opacity(0.8)
                            } else {
                                Rectangle().fill(.ultraThinMaterial)
                            }
                        }
                        .foregroundColor(service.isBitrateReduced ? .black : .white)
                        .cornerRadius(4)
                    }

                    if service.isConnected && service.viewerCount > 0 {
                        HStack(spacing: 4) {
                            Image(systemName: "eye.fill")
                                .font(.caption2)
                            Text("\(service.viewerCount)")
                                .font(.caption.bold())
                        }
                        .foregroundColor(.white)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 5)
                        .background(.ultraThinMaterial)
                        .cornerRadius(4)
                    }

                    if isLive { recordingBadge }

                    TimelineView(.periodic(from: .now, by: 0.5)) { _ in
                        Text(pi.label)
                            .font(.caption2)
                            .lineLimit(1)
                            .foregroundColor(.white)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 5)
                            .background(.ultraThinMaterial)
                            .cornerRadius(4)
                    }

                    if isLive && !service.isConnected && !service.isPaused && service.error == nil && service.cameraError == nil && !isStopping {
                        Text("Ansluter...")
                            .font(.caption)
                            .foregroundColor(.white.opacity(0.7))
                    }

                    Spacer()

                    // Highlight clip button
                    if isFilming && !service.isPaused {
                        Button {
                            createHighlight()
                        } label: {
                            Image(systemName: "star.fill")
                                .font(.title2)
                                .foregroundColor(star.isReady ? club.accent : .gray)
                                .padding(10)
                                .background(.ultraThinMaterial)
                                .clipShape(Circle())
                        }
                        .disabled(!star.isReady)
                    }

                    // Recording choices
                    if club.supportsRecordings {
                    Button {
                        withAnimation(.easeOut(duration: 0.15)) { showPicturePanel.toggle() }
                    } label: {
                        Image(systemName: "slider.horizontal.3")
                            .font(.title2)
                            .foregroundColor(showPicturePanel ? club.accent : .white)
                            .padding(10)
                            .background(.ultraThinMaterial)
                            .clipShape(Circle())
                    }
                    .accessibilityLabel("Inspelningsinställningar")
                    }

                    // Mute toggle
                    Button {
                        Task { await service.toggleMute() }
                    } label: {
                        Image(systemName: service.isMuted ? "mic.slash.fill" : "mic.fill")
                            .font(.title2)
                            .foregroundColor(service.isMuted ? .red : .white)
                            .padding(10)
                            .background(.ultraThinMaterial)
                            .clipShape(Circle())
                    }

                    // Camera switch
                    Button {
                        Task { await recording.changeCamera { await service.switchCamera() } }
                    } label: {
                        Image(systemName: "camera.rotate.fill")
                            .font(.title2)
                            .foregroundColor(.white)
                            .padding(10)
                            .background(.ultraThinMaterial)
                            .clipShape(Circle())
                    }
                }
                .padding(.horizontal, 20)
                .padding(.top, 8)
                .layoutPriority(1)

                if !showPicturePanel { Spacer() }

                // Zoom controls (right side), with the picture settings
                // beside them: within reach of the right thumb and clear of
                // the star and Stopp.
                HStack(alignment: .top, spacing: 12) {
                    Spacer(minLength: 20)
                    if showPicturePanel {
                        PicturePanel(service: service, recording: recording, accent: club.accent, isWide: isCompact)
                            .transition(.opacity)
                    }
                    VStack(spacing: 8) {
                        Button {
                            service.zoomIn()
                        } label: {
                            Image(systemName: "plus")
                                .font(.title2.bold())
                                .foregroundColor(.white)
                                .frame(width: 44, height: 44)
                                .background(.ultraThinMaterial)
                                .clipShape(Circle())
                        }

                        if service.currentZoom > 1.05 {
                            Text(String(format: "%.1fx", service.currentZoom))
                                .font(.caption2.bold().monospacedDigit())
                                .foregroundColor(.white)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 2)
                                .background(.ultraThinMaterial)
                                .cornerRadius(4)
                        }

                        Button {
                            service.zoomOut()
                        } label: {
                            Image(systemName: "minus")
                                .font(.title2.bold())
                                .foregroundColor(service.currentZoom > 1.05 ? .white : .white.opacity(0.4))
                                .frame(width: 44, height: 44)
                                .background(.ultraThinMaterial)
                                .clipShape(Circle())
                        }
                        .disabled(service.currentZoom <= 1.05)
                    }
                    .padding(.trailing, 20)
                }
                // The panel scrolls rather than push the star or Stopp away.
                .frame(maxHeight: showPicturePanel ? .infinity : nil)

                if !showPicturePanel { Spacer() }

                if let warning = conditions.warning {
                    WarningBanner(
                        warning: warning,
                        lighten: warning.suggestsLighter ? { recording.choose(.sameAsLive) } : nil,
                        close: { conditions.closeWarning() }
                    )
                    .padding(.horizontal, 20)
                }

                // Highlight clip confirmation toast
                if let clipConfirmation {
                    Text(clipConfirmation)
                        .lineLimit(1)
                        .minimumScaleFactor(0.7)
                        .font(.headline)
                        .padding(.horizontal, 16)
                        .padding(.vertical, 10)
                        .background(club.accent.opacity(0.9))
                        .foregroundColor(club.onAccent)
                        .cornerRadius(8)
                }

                // Error/reconnect message
                ForEach(problems, id: \.self) { problem in
                    Text(problem)
                        .font(.caption)
                        .foregroundColor(.white)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(10)
                        .background(Color.red.opacity(0.8))
                        .cornerRadius(8)
                        .padding(.horizontal, 20)
                }

                // Bottom buttons: Period break + Timeout (or Resume) + Stop.
                // One row in landscape; in portrait three are too narrow, so Stop
                // gets a row of its own.
                let buttonLayout = isCompact
                    ? AnyLayout(HStackLayout(spacing: 12))
                    : AnyLayout(VStackLayout(spacing: 12))
                buttonLayout {
                    HStack(spacing: 12) {
                        if service.isPaused {
                            Button {
                                resumeRecording()
                            } label: {
                                HStack(spacing: 8) {
                                    if isResuming {
                                        ProgressView()
                                            .tint(.white)
                                    }
                                    Image(systemName: "play.fill")
                                    Text(isResuming ? "Återupptar..." : "Återuppta")
                                        .fontWeight(.semibold)
                                }
                                .frame(maxWidth: .infinity, minHeight: 44)
                                .padding(.horizontal, 14)
                                .padding(.vertical, 2)
                                .background(Color.green)
                                .foregroundColor(.white)
                                .cornerRadius(8)
                            }
                            .disabled(pausing != nil || isResuming || isStopping)
                        } else {
                            pauseButton(.period, icon: "pause.fill", title: PauseType.period.label(in: club.sport))
                            pauseButton(.timeout, icon: "hand.raised.fill", title: PauseType.timeout.label(in: club.sport))
                        }
                    }

                    // Stop button
                    Button { showStopConfirmation = true } label: {
                        HStack(spacing: 8) {
                            if isStopping {
                                ProgressView()
                                    .tint(.white)
                            }
                            Image(systemName: "stop.fill")
                            Text(isStopping ? "Stoppar..." : "Stopp")
                                .fontWeight(.semibold)
                        }
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 2)
                        .background(Color.red)
                        .foregroundColor(.white)
                        .cornerRadius(8)
                    }
                    .disabled(isStopping)
                    .frame(maxWidth: isCompact ? 160 : .infinity)
                }
                .padding(.horizontal, isCompact ? 20 : 32)
                .padding(.bottom, isCompact ? 16 : 40)
                .layoutPriority(1)
            }

            if let pendingClip {
                teamChoice(pendingClip)
                    .transition(.opacity.combined(with: .scale(scale: 0.95)))
            }
        }
        .task(id: recording.session.stream?.id) { await pi.run(stream: recording.session.stream) }
        .onReceive(pi.$receiver) { receiver in recordScoreboardReading(receiver) }
        .onAppear {
            Pairing.shared.broadcastStarted()
            elapsedTime = 0
            UIApplication.shared.isIdleTimerDisabled = true
            OrientationManager.shared.lockLandscape()
            conditions.start()
            startFilming()
        }
        .onDisappear {
            startTask?.cancel()
            resumeTask?.cancel()
            timerTask?.cancel()
            timerTask = nil
            timerStartedOnce = false
            UIApplication.shared.isIdleTimerDisabled = false
            OrientationManager.shared.lockPortrait()
            conditions.stop()
            AwayNotice.hide()
            Task {
                await recording.finish()
                await service.cleanup()
            }
            Pairing.shared.broadcastEnded()
        }
        .confirmationDialog(isLive ? "Avsluta sändning?" : "Avsluta inspelningen?", isPresented: $showStopConfirmation) {
            Button(isLive ? "Stoppa sändning" : "Stoppa inspelningen", role: .destructive) {
                stopStream()
            }
            if isLive && !recording.isFull && club.supportsRecordings {
                Button("Sluta sända, fortsätt spela in") { stopBroadcasting() }
            }
            Button("Avbryt", role: .cancel) {}
        } message: {
            Text(isLive ? "Sändningen avslutas och kan inte återupptas" : "Matchen är slut och läggs upp efteråt")
        }
        .onChange(of: scenePhase) { newPhase in
            switch newPhase {
            case .background:
                leave()
            case .active:
                AwayNotice.hide()
                // Restore both video AND audio — iOS deactivates AVAudioSession
                // while the app is backgrounded, and without an explicit
                // re-activation the microphone produces no samples, which
                // silently strips audio from the next RTMP publish.
                Task {
                    await service.resumeVideo()
                    await service.resumeAudio()
                    recording.cameBack()
                }
            default:
                break
            }
        }
        .onChange(of: filmingLoad) { conditions.load = $0 }
        .onChange(of: conditions.isFull) { recording.setFull($0) }
        .onChange(of: conditions.isHot && isLive && recording.quality != nil) { limited in
            Task { await service.setHeatLimited(limited) }
        }
        .onChange(of: isFilming) { filming in
            if filming && !timerStartedOnce {
                // Start the timer only once — when filming begins.
                // It keeps running through pauses and reconnects.
                timerStartedOnce = true
                elapsedTime = 0
                timerTask = Task {
                    while !Task.isCancelled {
                        try? await Task.sleep(for: .seconds(1))
                        guard !Task.isCancelled else { return }
                        elapsedTime += 1
                    }
                }
            }
        }
    }

    private var badge: String {
        if service.isPaused { return service.pauseType?.label(in: club.sport).uppercased() ?? "PAUS" }
        return isLive ? "LIVE" : RecordingWords.badge(isRecording: recording.isRecording, trouble: recording.trouble)
    }

    /// Everything that is wrong now, in words.
    private var problems: [String] {
        var all = [service.cameraError, service.error, refusal].compactMap { $0 }
        // With a broadcast the match goes on without it, and the badge says enough.
        // Without one there is nothing else.
        if !isLive, let trouble = recording.trouble, trouble != .noPicture || service.cameraError == nil {
            all.append(RecordingWords.trouble(trouble))
        }
        return all
    }

    private var isOnAir: Bool { isLive ? service.isConnected : recording.isRecording }

    private var filmingLoad: FilmingLoad {
        FilmingLoad(
            isLive: isLive,
            recordingBytesPerSecond: recording.quality.map { Double($0.videoBitRate + $0.audioBitRate) / 8 },
            canBeLighter: recording.canBeLighter,
            hasRunOut: recording.hasRunOut
        )
    }

    private func recordScoreboardReading(_ receiver: CameraPiReceiver) {
        guard recording.isRecording else { lastRecordedPiTime = nil; return }
        let now = ProcessInfo.processInfo.systemUptime
        guard let latest = receiver.latest, let position = receiver.mapping(at: now) else {
            if lastRecordedPiTime != nil {
                lastRecordedPiTime = nil
                recording.recordPiLoss(id: "pi-loss:\(UUID().uuidString)", cameraTime: now)
            }
            return
        }
        // Keep periodic evidence even while scores stand still. Avoid rewriting
        // the whole manifest for every radio reading.
        if let previous = lastRecordedPiTime, position.cameraTime - previous < 1 { return }
        lastRecordedPiTime = position.cameraTime
        recording.recordPiReading(latest, cameraTime: position.cameraTime, uncertainty: position.uncertainty,
                                  at: Date().addingTimeInterval(position.cameraTime - now))
    }

    /// A small sign that the phone is saving the match too, or that it cannot.
    @ViewBuilder
    private var recordingBadge: some View {
        let isInTrouble = recording.trouble != nil
        if recording.isRecording || isInTrouble {
            Image(systemName: isInTrouble ? "exclamationmark.triangle.fill" : "record.circle")
                .font(.caption)
                .foregroundColor(isInTrouble ? .orange : .white)
                .padding(5)
                .background(.ultraThinMaterial)
                .cornerRadius(4)
                .accessibilityLabel(isInTrouble ? "Spelar inte in på telefonen" : "Spelar in på telefonen")
        }
    }

    // MARK: - Filming

    private func startFilming() {
        let session = recording.session
        recording.onKept = { [id = recording.id, onChange] in onChange(.recording(id)) }
        recording.whenRecordedLocally { [id = recording.id, onChange] in
            onChange(.recordingOnly(session, recordingId: id))
        }
        conditions.load = filmingLoad
        service.onLink = { [recording] link in
            switch link {
            case .live: recording.wentLive()
            case .lost: recording.lostConnection()
            case .reduced: recording.wasReduced()
            }
        }
        service.beforeConnecting = { [recording] in
            guard let streamId = recording.session.stream?.id else { return nil }
            let outbox = EventOutbox.shared
            if !outbox.items.isEmpty { _ = await firstResult(within: 5) { await outbox.flush() } }
            return outbox.rtmpUrl(for: streamId)
        }
        service.lastArrival = { [recorder = recording.recorder] in recorder.lastArrival }
        service.recordingQuality = club.supportsRecordings ? recording.captureQuality : nil
        startTask = Task {
            // Before the camera, so that the first sound is there when the first picture comes.
            await service.mixer.addOutput(recording.recorder)
            guard !Task.isCancelled else { return }
            recording.start()
            if let type = recording.pausedAs { await service.setPaused(type) }
            await service.prepare()
            guard !Task.isCancelled, let stream = recording.session.stream else { return }
            guard service.cameraError == nil else {
                // The platform reserved this broadcast before iOS asked for access.
                _ = EventOutbox.shared.enqueue(.stop, streamId: stream.id, joinId: stream.joinId)
                return
            }
            await service.start(rtmpUrl: stream.rtmpUrl, streamId: stream.id)
        }
    }

    /// The app is going to the background. iOS takes the camera and gives a few
    /// seconds, which is enough to write down the last of the recording.
    private func leave() {
        let time = BackgroundTime("recording")
        recording.wentAway()
        let isMissing = !service.isPaused && !isStopping
        Task {
            await service.pauseVideo()
            if isMissing { await AwayNotice.show() }
            _ = await firstResult(within: 15) { await recording.recorder.settle() }
            time.end()
        }
    }

    /// Give something to the platform. Nil when there is no broadcast, or when
    /// the answer takes so long that the photographer should not wait for it.
    private func send(
        _ action: EventOutbox.Item.Action, id: String = UUID().uuidString.lowercased(), at time: Date, within seconds: Double = 5
    ) async -> EventOutbox.Outcome {
        guard let stream = recording.session.stream else { return .sent(clipTeamName: nil) }
        let delivery = EventOutbox.shared.enqueue(action, streamId: stream.id, joinId: stream.joinId, id: id, at: time)
        return await firstResult(within: seconds) {
            await delivery.value
        } ?? .queued
    }

    private func formatElapsed(_ seconds: TimeInterval) -> String {
        let totalSeconds = Int(seconds)
        let h = totalSeconds / 3600
        let m = (totalSeconds % 3600) / 60
        let s = totalSeconds % 60
        if h > 0 {
            return String(format: "%d:%02d:%02d", h, m, s)
        } else {
            return String(format: "%02d:%02d", m, s)
        }
    }

    /// How long the team choice waits before the clip is saved for our team.
    private static let clipChoiceSeconds: Double = 4

    /// A star press whose team is not chosen yet. The timestamp is the press.
    struct PendingClip: Equatable {
        /// Also the clip's `clientId`.
        let id: String
        let pressedAt: Date
    }

    private var ownTeamName: String {
        Self.nonEmpty(recording.session.team) ?? club.homeTeam
    }

    private var opponentTeamName: String {
        Self.nonEmpty(recording.session.opponent) ?? "Motståndare"
    }

    private static func nonEmpty(_ s: String?) -> String? {
        guard let s = s?.trimmingCharacters(in: .whitespaces), !s.isEmpty else { return nil }
        return s
    }

    /// The star press. The clip's moment is now; on a platform with guest spaces
    /// the team is chosen afterwards, and our team is assumed if nobody chooses.
    private func createHighlight() {
        star.pressed()
        let generator = UIImpactFeedbackGenerator(style: .medium)
        generator.impactOccurred()

        let pending = PendingClip(id: UUID().uuidString.lowercased(), pressedAt: Date())
        // Written down before anything else, so that the press is never lost.
        recording.clip(
            pending.id, team: club.supportsGuestSpaces ? APIService.ClipTeam.own.rawValue : nil, at: pending.pressedAt
        )

        guard club.supportsGuestSpaces else {
            Task { await sendClip(pending, team: nil) }
            return
        }

        withAnimation(.easeOut(duration: 0.15)) { pendingClip = pending }
        Task {
            try? await Task.sleep(for: .seconds(Self.clipChoiceSeconds))
            if pendingClip == pending { chooseTeam(.own) }
        }
    }

    private func chooseTeam(_ team: APIService.ClipTeam) {
        guard let pending = pendingClip else { return }
        withAnimation(.easeIn(duration: 0.15)) { pendingClip = nil }
        Task { await sendClip(pending, team: team) }
    }

    /// Sends the clip and shows where it went. The star does not wait for it.
    private func sendClip(_ clip: PendingClip, team: APIService.ClipTeam?) async {
        if let team { recording.setTeam(team.rawValue, ofClip: clip.id) }
        let outcome = await send(.clip(team: team, label: nil), id: clip.id, at: clip.pressedAt, within: 8)
        var clipTeamName: String?
        switch outcome {
        case .refused(let message):
            refuse("Höjdpunkten kunde inte sparas hos klubben: \(message)")
        case .queued:
            confirm("⭐ \(Self.savedForLater)")
        case .sent(let name):
            clipTeamName = name
            fallthrough
        case .pending:
            switch team {
            case .none: confirm("⭐ Höjdpunkt sparad!")
            case .own: confirm("⭐ Sparat för \(ownTeamName)")
            case .opponent: confirm("⭐ Sparat för \(Self.nonEmpty(clipTeamName) ?? opponentTeamName)")
            }
        }
    }

    private static let savedForLater = "Sparad, skickas när nätet är tillbaka"

    private func confirm(_ message: String) {
        withAnimation { clipConfirmation = message }
        Task {
            try? await Task.sleep(for: .seconds(2))
            if clipConfirmation == message {
                withAnimation { clipConfirmation = nil }
            }
        }
    }

    private func refuse(_ message: String) {
        refusal = message
        Task {
            try? await Task.sleep(for: .seconds(6))
            if refusal == message { refusal = nil }
        }
    }

    /// Two big buttons in the middle of the screen, away from the edges and
    /// their system gestures, with a bar that runs out when our team is assumed.
    private func teamChoice(_ pending: PendingClip) -> some View {
        VStack(spacing: 14) {
            Text("Vems höjdpunkt?")
                .font(.headline)
                .foregroundColor(.white)
                .shadow(radius: 3)

            let layout = isCompact
                ? AnyLayout(HStackLayout(spacing: 20))
                : AnyLayout(VStackLayout(spacing: 16))
            layout {
                teamButton(ownTeamName, background: club.accent, foreground: club.onAccent) {
                    chooseTeam(.own)
                }
                teamButton(opponentTeamName, background: Color.white, foreground: .black) {
                    chooseTeam(.opponent)
                }
            }

            ClipChoiceCountdown(seconds: Self.clipChoiceSeconds)
                .id(pending.id)
                .frame(maxWidth: isCompact ? 460 : 280)
        }
        .padding(20)
        .background(Color.black.opacity(0.55))
        .cornerRadius(20)
        .padding(.horizontal, 60)
    }

    private func teamButton(_ name: String, background: Color, foreground: Color, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(name)
                .font(.title2.bold())
                .lineLimit(2)
                .minimumScaleFactor(0.6)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 16)
                .frame(width: isCompact ? 220 : 260, height: isCompact ? 110 : 90)
                .background(background)
                .foregroundColor(foreground)
                .cornerRadius(16)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func stopStream() {
        isStopping = true
        resumeTask?.cancel()
        startTask?.cancel()
        // Stop forwarding samples immediately, even while a highlight or
        // recording is being finalized and the screen is still visible.
        Task { await service.stop() }
        let pressed = Date()

        Task {
            // A star press still waiting for its team is saved for our team
            // before the stream goes away.
            if let pending = pendingClip {
                pendingClip = nil
                await sendClip(pending, team: .own)
            }

            // Finish the local recording alongside the server stop.
            async let finished: Void? = firstResult(within: 6) { await recording.finish() }
            _ = await send(.stop, at: pressed)
            _ = await finished

            // Lock portrait before the transition so UIKit processes it.
            OrientationManager.shared.lockPortrait()

            // Ask for the result on the start screen.
            isStopping = false
            onStop(finishedMatch())
        }
    }

    /// The broadcast has been given up, for lack of a network for example, but the
    /// match goes on being recorded (#301).
    private func stopBroadcasting() {
        resumeTask?.cancel()
        let resumedLocally = isResuming
        isResuming = false
        Task {
            await Self.stopBroadcasting(recording, outbox: .shared, onChange: onChange) {
                await service.stop()
                if resumedLocally && service.isPaused { await service.setPaused(nil) }
            }
        }
    }

    /// The order matters: the app may go away between any two of these, and the
    /// match is still being filmed.
    static func stopBroadcasting(
        _ recording: MatchRecording, outbox: EventOutbox, onChange: @escaping (Change) -> Void, hangUp: () async -> Void
    ) async {
        guard let stream = recording.session.stream else { return }
        recording.stopBroadcasting()
        onChange(.broadcastEnded)
        let delivery = outbox.enqueue(.stop, streamId: stream.id, joinId: stream.joinId)
        await hangUp()
        _ = await firstResult(within: 5) { await delivery.value }
        recording.whenRecordedLocally { [session = recording.session, id = recording.id] in
            onChange(.recordingOnly(session, recordingId: id))
        }
    }

    /// The match to ask the result for, or nil when there is no point: the
    /// platform cannot keep one, or the recording is too short to be listed.
    private func finishedMatch() -> FinishedMatch? {
        let recordingId = RecordingStore.shared[recording.id]?.id
        // The few seconds after a crash may be the end of a whole match.
        guard club.supportsMatchResult, elapsedTime >= 10 || recording.session.isContinuation, let id = recording.streamId ?? recordingId else { return nil }
        return FinishedMatch(id: id, homeTeam: ownTeamName, awayTeam: opponentTeamName)
    }

    private func pauseColor(_ type: PauseType) -> Color {
        switch type {
        case .period: return .orange
        case .timeout: return Color(red: 0.11, green: 0.40, blue: 0.82)
        }
    }

    private func pauseTextColor(_ type: PauseType) -> Color {
        type == .period ? .black : .white
    }

    private func pauseButton(_ type: PauseType, icon: String, title: String) -> some View {
        Button {
            pauseRecording(type)
        } label: {
            HStack(spacing: 8) {
                if pausing == type {
                    ProgressView()
                        .tint(pauseTextColor(type))
                }
                Image(systemName: icon)
                Text(pausing == type ? "Pausar..." : title)
                    .fontWeight(.semibold)
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
            }
            .frame(maxWidth: .infinity, minHeight: 44)
            .padding(.horizontal, 14)
            .padding(.vertical, 2)
            .background(pauseColor(type))
            .foregroundColor(pauseTextColor(type))
            .cornerRadius(8)
        }
        .disabled(pausing != nil || isStopping || !isFilming)
    }

    private func pauseRecording(_ type: PauseType) {
        pausing = type
        let pressed = Date()
        recording.pause(type, at: pressed)
        onChange(.paused(type))
        let delivery = recording.session.stream.map {
            EventOutbox.shared.enqueue(.pause(type), streamId: $0.id, joinId: $0.joinId, at: pressed)
        }
        Task {
            guard let delivery else {
                await service.setPaused(type)
                pausing = nil
                return
            }
            // Stop sending picture and sound immediately, even if an earlier
            // highlight is still at the head of the queue (#309).
            await service.pauseStream(type: type)
            pausing = nil
            let outcome = await firstResult(within: 5) { await delivery.value } ?? .queued
            if isLive && !isStopping { show(outcome, refused: "Kunde inte pausa") }
        }
    }

    private func resumeRecording() {
        isResuming = true
        let pressed = Date()
        // The recording goes on at once, and does not wait for the network.
        recording.resume(at: pressed)
        onChange(.paused(nil))
        resumeTask = Task {
            guard !Task.isCancelled else { return }
            guard let stream = recording.session.stream else {
                isResuming = false
                await service.setPaused(nil)
                return
            }
            let outcome = await send(.resume, at: pressed)
            guard Self.canResume(recording, stream: stream) else { return }
            isResuming = false
            show(outcome, refused: "Kunde inte återuppta")
            if case .refused = outcome {
                // A definitive refusal leaves the broadcast paused. Let the
                // photographer try again or continue recording locally.
                let type = service.pauseType ?? .period
                recording.pause(type)
                onChange(.paused(type))
                return
            }
            await service.resumeStream(rtmpUrl: EventOutbox.shared.rtmpUrl(for: stream.id) ?? stream.rtmpUrl)
        }
    }

    /// A delayed reply must not revive RTMP after either stop button (#310).
    static func canResume(_ recording: MatchRecording, stream: StreamInfo) -> Bool {
        !Task.isCancelled && recording.session.stream == stream
    }

    private func show(_ outcome: EventOutbox.Outcome, refused: String) {
        switch outcome {
        case .queued: confirm(Self.savedForLater)
        case .refused(let message): refuse("\(refused): \(message)")
        case .sent, .pending: break
        }
    }
}

/// A bar that empties over `seconds`, showing how long the team choice stays open.
private struct ClipChoiceCountdown: View {
    let seconds: Double
    @State private var remaining: CGFloat = 1

    var body: some View {
        GeometryReader { geo in
            Capsule()
                .fill(Color.white.opacity(0.25))
                .overlay(alignment: .leading) {
                    Capsule()
                        .fill(Color.white)
                        .frame(width: geo.size.width * remaining)
                }
        }
        .frame(height: 6)
        .onAppear {
            withAnimation(.linear(duration: seconds)) { remaining = 0 }
        }
    }
}
