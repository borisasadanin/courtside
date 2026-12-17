import SwiftUI

enum ComponentStatus: Equatable {
    case checking
    case healthy
    case starting
    /// Deliberately not running, like a sändningsmotor nobody has started yet.
    case off
    case unhealthy(String)
}

struct StartView: View {
    @Binding var session: MatchSession?
    @State private var name = UserDefaults.standard.string(forKey: "courtside_last_name") ?? ""
    @State private var opponent = UserDefaults.standard.string(forKey: "courtside_last_opponent") ?? ""
    @State private var team = UserDefaults.standard.string(forKey: "courtside_last_team")
        ?? Club.shared.homeTeam
    @State private var selectedQuality: StreamQuality = StreamQuality.saved
    @State private var isStabilizationOn = StabilizationSetting.isOn
    @State private var supports1080p = StreamQuality.deviceSupports1080p
    @State private var isLoading = false
    /// The broadcast being started.
    @State private var startTask: Task<Void, Never>?
    @State private var errorMessage: String?

    @State private var backendStatus: ComponentStatus = .checking
    @State private var restreamerStatus: ComponentStatus = .checking
    @State private var websiteStatus: ComponentStatus = .checking
    @State private var healthCheckTasks: [Task<Void, Never>] = []
    @State private var pollTask: Task<Void, Never>?
    @State private var isStoppingRestreamer = false
    @State private var isStartingRestreamer = false
    @State private var restreamerStartRequestedAt: Date?
    @State private var restreamerShutdownIn: Int?
    @State private var isNotifying = false
    @State private var hasNotified = false
    @State private var showNotifyConfirmation = false
    @State private var showUnpairConfirmation = false
    @State private var showStopRestreamerConfirmation = false
    @State private var isUnpairing = false
    @State private var platformVersion: String?

    /// Today's matches from the club's schedule. Empty hides the section, which
    /// is also how a platform without a schedule looks.
    @State private var todaysMatches: [ScheduledMatch] = []
    @State private var selectedMatchId: String?
    /// Set when the user picks Annan match, so a refresh does not pick for them.
    @State private var prefersManualEntry = false
    /// What the user had typed before a match filled in the teams.
    @State private var manualTeam = ""
    @State private var manualOpponent = ""
    @State private var matchesTask: Task<Void, Never>?

    @StateObject private var club = Club.shared
    @ObservedObject private var inProgress = MatchInProgress.shared
    @ObservedObject private var recordings = RecordingStore.shared
    @ObservedObject private var uploader = RecordingUploader.shared

    @State private var showRecordings = false
    @State private var showRecordingSettings = false
    /// Read again whenever it may have changed; see `refreshRecordingSummary`.
    @State private var recordingQuality = RecordingSettings.recordedQuality()
    @State private var freeSpace = RecordingSpace.free()

    /// Going back to a match after a crash.
    @State private var resumeTask: Task<Void, Never>?
    @State private var resumeNote: String?

    /// What to start once the one-time sheet about notifications is done with.
    @State private var beforeFilming: StartKind?
    @State private var question: Question?

    private enum StartKind: String, Identifiable {
        case live, recordOnly
        var id: String { rawValue }
    }

    private struct Question: Identifiable {
        let recording: StoredRecording
        let matches: [ScheduledMatch]
        var id: String { recording.id }
    }

    @Environment(\.verticalSizeClass) private var verticalSizeClass

    private var isCompact: Bool { verticalSizeClass == .compact }
    private var logoSize: CGFloat { isCompact ? 50 : 100 }
    private var sectionSpacing: CGFloat { isCompact ? 16 : 32 }
    private var horizontalPad: CGFloat { isCompact ? 20 : 32 }

    /// How often the sändningsmotor is checked while this screen is up; server
    /// and viewers' page, which are always on, every `slowPollEvery` rounds.
    private static let pollInterval: Duration = .seconds(5)
    private static let slowPollEvery = 6

    private var allHealthy: Bool {
        backendStatus == .healthy && restreamerStatus == .healthy && websiteStatus == .healthy
    }

    /// Telling viewers a match is coming only reaches the server, so it does
    /// not have to wait for the sändningsmotor.
    private var canNotify: Bool {
        backendStatus == .healthy
    }

    /// Minutes left before the backend shuts the idle sändningsmotor down.
    private var restreamerShutdownMinutes: Int? {
        restreamerShutdownIn.map { max(1, Int((Double($0) / 60).rounded(.up))) }
    }

    private var restreamerReadyLabel: String {
        restreamerShutdownMinutes.map { "Redo · stängs av om \($0) min" } ?? "Redo"
    }

    private var canStartRestreamer: Bool {
        switch restreamerStatus {
        case .off, .unhealthy: return true
        default: return false
        }
    }

    private var selectedMatch: ScheduledMatch? {
        todaysMatches.first { $0.id == selectedMatchId }
    }

    private var canStart: Bool {
        allHealthy && !name.trimmingCharacters(in: .whitespaces).isEmpty && !isLoading && resumeTask == nil
    }

    /// Needs nothing but the phone: the club is reached afterwards.
    private var canRecordOnly: Bool {
        !name.trimmingCharacters(in: .whitespaces).isEmpty && resumeTask == nil
    }

    private var unfinishedMatch: MatchInProgress.Match? {
        guard let match = inProgress.unfinished(apiUrl: Pairing.shared.credentials?.apiUrl) else { return nil }
        // A match that was broadcast can only be gone back to on a platform that
        // knows how. One that was only recorded is on the phone.
        return match.streamId == nil || club.supportsMatchResume ? match : nil
    }

    var body: some View {
        ZStack(alignment: .topTrailing) {
            Color.black.ignoresSafeArea()

            ScrollView {
            VStack(spacing: sectionSpacing) {
                Spacer(minLength: isCompact ? 8 : 20)

                // Logo + Title
                VStack(spacing: isCompact ? 2 : 4) {
                    ZStack(alignment: .bottom) {
                        ClubLogo(url: club.logoURL)
                            .frame(width: logoSize, height: logoSize)

                        Text("LIVE")
                            .font(.system(size: isCompact ? 8 : 12, weight: .black))
                            .tracking(2)
                            .foregroundColor(.white)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(Color.red)
                            .cornerRadius(3)
                            .offset(y: isCompact ? 4 : 6)
                    }

                    Text(club.name.uppercased())
                        .font(isCompact ? .subheadline.bold() : .title2.bold())
                        .foregroundColor(club.accent)
                }

                if let match = unfinishedMatch {
                    ResumeMatchCard(
                        match: match,
                        note: resumeNote,
                        isWorking: resumeTask != nil,
                        recordOnly: match.streamId != nil && club.supportsRecordings ? { goOnRecordingOnly(match) } : nil,
                        goOn: { goOn(with: match) },
                        end: { endUnfinished(match) }
                    )
                    .padding(.horizontal, horizontalPad)
                }

                // System status
                VStack(spacing: 8) {
                    HStack {
                        Text("Systemstatus")
                            .font(.caption.bold())
                            .foregroundColor(.white.opacity(0.6))
                        Spacer()
                        Button {
                            runHealthChecks()
                            loadMatches()
                        } label: {
                            Image(systemName: "arrow.clockwise")
                                .font(.caption)
                                .foregroundColor(club.accent)
                        }
                    }

                    StatusRow(label: "Server", status: backendStatus)
                    StatusRow(label: "Sändningsmotor", status: restreamerStatus, healthyLabel: restreamerReadyLabel)
                    StatusRow(label: "Tittarsida", status: websiteStatus)

                    if let hint = statusHint {
                        Text(hint)
                            .font(.caption2)
                            .foregroundColor(.white.opacity(0.6))
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.top, 4)
                    }
                }
                .padding(14)
                .background(Color(white: 0.08))
                .cornerRadius(8)
                .padding(.horizontal, horizontalPad)

                // Start/Stop Restreamer button. Starting it is always the
                // user's call: it costs money for as long as it runs.
                if canStartRestreamer {
                    Button {
                        Task { await startRestreamer() }
                    } label: {
                        HStack(spacing: 6) {
                            if isStartingRestreamer {
                                ProgressView()
                                    .scaleEffect(0.7)
                                    .tint(club.onAccent)
                            } else {
                                Image(systemName: "bolt.fill")
                            }
                            Text(isStartingRestreamer ? "Startar..." : "Starta sändningsmotor")
                                .font(.caption)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(10)
                        .background(club.accent.opacity(0.9))
                        .foregroundColor(club.onAccent)
                        .cornerRadius(6)
                    }
                    .disabled(isStartingRestreamer)
                    .padding(.horizontal, horizontalPad)
                } else if restreamerStatus == .healthy {
                    Button {
                        showStopRestreamerConfirmation = true
                    } label: {
                        HStack(spacing: 6) {
                            if isStoppingRestreamer {
                                ProgressView()
                                    .scaleEffect(0.7)
                                    .tint(.white)
                            } else {
                                Image(systemName: "power")
                            }
                            Text(isStoppingRestreamer ? "Stänger av..." : "Stäng av sändningsmotor")
                                .font(.caption)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(10)
                        .background(Color(white: 0.12))
                        .foregroundColor(.red.opacity(0.8))
                        .cornerRadius(6)
                    }
                    .disabled(isStoppingRestreamer)
                    .padding(.horizontal, horizontalPad)
                    .confirmationDialog(
                        "Stäng av sändningsmotorn?",
                        isPresented: $showStopRestreamerConfirmation,
                        titleVisibility: .visible
                    ) {
                        Button("Stäng av", role: .destructive) {
                            Task { await stopRestreamer() }
                        }
                    } message: {
                        Text("Ingen kan sända förrän den startats igen, och en ny start tar 1–3 minuter.")
                    }
                }

                if !todaysMatches.isEmpty {
                    todaysMatchesSection
                        .padding(.horizontal, horizontalPad)
                }

                // Name + match fields
                VStack(spacing: 12) {
                    // Shown to every viewer as the camera's name, so it asks
                    // for a place rather than a person.
                    TextField("Kameranamn, t.ex. Läktaren", text: $name)
                        .textFieldStyle(.plain)
                        .padding(14)
                        .background(Color(white: 0.12))
                        .cornerRadius(8)
                        .foregroundColor(.white)
                        .autocorrectionDisabled()
                        .textInputAutocapitalization(.sentences)

                    teamField("Hemmalag", text: $team)
                    teamField("Motståndarlag", text: $opponent)

                    Text("Syns för alla tittare. Skriv inte ditt eget eller spelares fullständiga namn.")
                        .font(.caption)
                        .foregroundColor(.gray)
                        .frame(maxWidth: .infinity, alignment: .leading)

                    if let errorMessage {
                        Text(errorMessage)
                            .font(.caption)
                            .foregroundColor(.red)
                    }
                }
                .padding(.horizontal, horizontalPad)

                // Quality picker
                VStack(spacing: 8) {
                    HStack {
                        Text("Sändningskvalitet")
                            .font(.caption.bold())
                            .foregroundColor(.white.opacity(0.6))
                        Spacer()
                    }

                    HStack(spacing: 8) {
                        ForEach(StreamQuality.allCases) { quality in
                            let isDisabled = quality.requires1080p && !supports1080p
                            Button {
                                selectedQuality = quality
                                quality.save()
                            } label: {
                                VStack(spacing: 4) {
                                    Text(quality.shortLabel)
                                        .font(.caption.bold())
                                    Text(quality.bitrateLabel)
                                        .font(.caption2)
                                        .foregroundColor(
                                            selectedQuality == quality
                                                ? club.onAccent.opacity(0.7)
                                                : .white.opacity(0.4)
                                        )
                                }
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 10)
                                .background(
                                    selectedQuality == quality
                                        ? club.accent
                                        : Color(white: 0.12)
                                )
                                .foregroundColor(
                                    selectedQuality == quality ? club.onAccent : .white
                                )
                                .cornerRadius(6)
                                .opacity(isDisabled ? 0.4 : 1.0)
                            }
                            .disabled(isDisabled)
                        }
                    }

                    if !supports1080p {
                        Text("1080p ej tillgängligt på denna enhet")
                            .font(.caption2)
                            .foregroundColor(.white.opacity(0.4))
                    }
                }
                .padding(.horizontal, horizontalPad)

                // Stabilization. Also changeable during the broadcast, so it
                // is read again when this screen comes back.
                Toggle(isOn: $isStabilizationOn) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Bildstabilisering")
                            .font(.subheadline)
                            .foregroundColor(.white)
                        Text("Stäng av om du använder gimbal eller stativ.")
                            .font(.caption)
                            .foregroundColor(.white.opacity(0.6))
                    }
                }
                .tint(club.accent)
                .padding(14)
                .background(Color(white: 0.12))
                .cornerRadius(8)
                .padding(.horizontal, horizontalPad)
                .onChange(of: isStabilizationOn) { on in
                    StabilizationSetting.isOn = on
                }

                if club.supportsRecordings {
                    recordingSection
                        .padding(.horizontal, horizontalPad)
                }

                // Notify viewers button
                if canNotify {
                    Button {
                        Task { await notifyViewers() }
                    } label: {
                        HStack(spacing: 8) {
                            if isNotifying {
                                ProgressView()
                                    .scaleEffect(0.7)
                                    .tint(.white)
                            } else if showNotifyConfirmation {
                                Image(systemName: "checkmark.circle.fill")
                            } else {
                                Image(systemName: hasNotified ? "arrow.triangle.2.circlepath" : "bell.fill")
                            }
                            Text(showNotifyConfirmation ? "Tittare meddelade!" : (hasNotified ? "Uppdatera tittare" : "Meddela tittare"))
                                .font(.subheadline)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(12)
                        .background(showNotifyConfirmation ? Color.green.opacity(0.3) : Color(white: 0.15))
                        .foregroundColor(showNotifyConfirmation ? .green : club.accent)
                        .cornerRadius(8)
                        .overlay(
                            RoundedRectangle(cornerRadius: 8)
                                .stroke(showNotifyConfirmation ? Color.green.opacity(0.3) : club.accent.opacity(0.3), lineWidth: 1)
                        )
                    }
                    .disabled(isNotifying || showNotifyConfirmation)
                    .padding(.horizontal, horizontalPad)
                }

                // Start button
                VStack(spacing: 12) {
                Button { start(.live) } label: {
                    HStack(spacing: 8) {
                        if isLoading {
                            ProgressView()
                                .tint(club.onAccent)
                        }
                        Text(isLoading ? "Ansluter..." : "Sänd live")
                            .fontWeight(.semibold)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(14)
                    .background(canStart ? club.accent : club.accent.opacity(0.4))
                    .foregroundColor(club.onAccent)
                    .cornerRadius(8)
                }
                .disabled(!canStart)

                if club.supportsRecordings {
                    Button { start(.recordOnly) } label: {
                        // While a broadcast is being started: do not wait for it.
                        Text(isLoading ? "Spela in utan att sända" : "Spela bara in")
                            .fontWeight(.semibold)
                            .frame(maxWidth: .infinity)
                            .padding(14)
                            .background(Color(white: 0.15))
                            .foregroundColor(.white.opacity(canRecordOnly ? 1 : 0.4))
                            .cornerRadius(8)
                    }
                    .disabled(!canRecordOnly)
                    .accessibilityHint("Filmar utan att sända. Fungerar utan nät.")
                }

                Text(startHint)
                    .font(.caption2)
                    .foregroundColor(.white.opacity(0.5))
                    .multilineTextAlignment(.center)
                }
                .padding(.horizontal, horizontalPad)

                Spacer(minLength: isCompact ? 8 : 20)
                if !isCompact { Spacer(minLength: 20) }
            }
            .frame(minHeight: UIScreen.main.bounds.height)
            }

            Menu {
                Button(role: .destructive) {
                    showUnpairConfirmation = true
                } label: {
                    Label("Koppla bort från \(club.name)",
                          systemImage: "link.badge.minus")
                }
                Section {
                    Text("Courtside Kamera \(AppVersion.display)")
                }
            } label: {
                Image(systemName: "gearshape")
                    .font(.title3)
                    .foregroundColor(.white.opacity(0.6))
                    .padding(16)
            }
            .disabled(isUnpairing)
            .accessibilityLabel("Inställningar")
        }
        .confirmationDialog(
            "Koppla bort från \(club.name)?",
            isPresented: $showUnpairConfirmation,
            titleVisibility: .visible
        ) {
            Button("Koppla bort", role: .destructive) {
                isUnpairing = true
                Task { await Pairing.shared.unpair() }
            }
        } message: {
            Text(unpairMessage)
        }
        .sheet(isPresented: $showRecordings, onDismiss: refreshRecordingSummary) { RecordingsView() }
        .sheet(isPresented: $showRecordingSettings, onDismiss: refreshRecordingSummary) {
            RecordingSettingsView(liveQuality: selectedQuality) {
                // After this sheet has gone; two cannot be up at once.
                Task {
                    try? await Task.sleep(for: .seconds(0.6))
                    showRecordings = true
                }
            }
        }
        .sheet(item: $beforeFilming) { kind in
            BeforeFilmingView {
                beforeFilming = nil
                begin(kind)
            }
        }
        .sheet(item: $question, onDismiss: loadMatches) { question in
            MatchQuestionView(recording: question.recording, matches: question.matches) { match in
                recordings.update(question.recording.id, flushed: true) { recording in
                    if let match { recording.manifest.matchId = match.id }
                    recording.note { $0.askedForMatch = true }
                }
                self.question = nil
            }
            .interactiveDismissDisabled()
        }
        .onChange(of: selectedQuality) { _ in refreshRecordingSummary() }
        .onChange(of: recordings.totalBytes) { _ in refreshRecordingSummary() }
        .onAppear {
            settleLeftOver()
            refreshRecordingSummary()
            OrientationManager.shared.lockPortrait()
            isStabilizationOn = StabilizationSetting.isOn
            runHealthChecks()
            startPolling()
            loadMatches()
        }
        .onReceive(NetworkStatus.shared.$isOnline.removeDuplicates().dropFirst()) { online in
            if online { loadMatches() }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.willEnterForegroundNotification)) { _ in
            loadMatches()
            settleLeftOver()
            refreshRecordingSummary()
        }
        .onDisappear {
            healthCheckTasks.forEach { $0.cancel() }
            pollTask?.cancel()
            pollTask = nil
            matchesTask?.cancel()
            resumeTask?.cancel()
            resumeTask = nil
            startTask?.cancel()
            startTask = nil
        }
    }

    // MARK: - Local recording

    /// Two rows: what will be recorded and whether it fits, and what is already
    /// on the phone. The rest is behind them.
    private var recordingSection: some View {
        VStack(spacing: 8) {
            SummaryRow(
                title: "Lokal inspelning",
                detail: recordingSummary.text,
                isWarning: recordingSummary.isWarning
            ) { showRecordingSettings = true }

            if !recordings.recordings.isEmpty {
                SummaryRow(title: "Inspelningar", detail: recordingsSummary, isWarning: false) { showRecordings = true }
            }
        }
    }

    private var recordingSummary: (text: String, isWarning: Bool) {
        guard let quality = recordingQuality else { return ("Avstängd", true) }
        guard let free = freeSpace else { return (quality.label, false) }
        let fits = RecordingSpace.matches(in: free, quality) > 0
        let text = RecordingSpace.describe(free: free, quality)
        return (fits ? text : text + ". Välj lägre kvalitet eller rensa.", !fits)
    }

    private var recordingsSummary: String {
        let waiting = uploader.notUploaded(for: Pairing.shared.credentials?.apiUrl)
        if let id = uploader.current, let recording = recordings[id] {
            let share = Double(uploader.sentBytes(recording)) / Double(max(1, recording.manifest.totalBytes))
            return "Laddar upp, \(Int(share * 100)) %"
        }
        if !waiting.isEmpty { return "\(waiting.count) inte uppladdad\(waiting.count == 1 ? "" : "e")" }
        let left = recordings.recordings.filter(\.hasFiles).count
        return left == 0 ? "Allt är uppladdat" : "\(left) på telefonen"
    }

    private func refreshRecordingSummary() {
        recordingQuality = RecordingSettings.recordedQuality(live: selectedQuality)
        freeSpace = RecordingSpace.free()
    }

    private var unpairMessage: String {
        let waiting = uploader.notUploaded(for: Pairing.shared.credentials?.apiUrl).count
        let reset = "Appen nollställs och du behöver skanna en ny kod för att sända igen."
        guard waiting > 0 else { return reset }
        let what = waiting == 1 ? "En inspelning är inte klar" : "\(waiting) inspelningar är inte klara"
        return "\(what). Kopplar du bort kameran nu når \(waiting == 1 ? "den" : "de") kanske aldrig klubben. Ladda upp först. \(reset)"
    }

    private var startHint: String {
        let calls = "Slå på Stör ej först, så att ett samtal inte stannar filmningen."
        if name.trimmingCharacters(in: .whitespaces).isEmpty { return "Skriv ett kameranamn först. " + calls }
        guard !allHealthy, backendStatus != .checking else { return calls }
        return (club.supportsRecordings
            ? "Alla system måste vara online för att sända. Spela bara in fungerar ändå. "
            : "Alla system måste vara online för att sända. ") + calls
    }

    // MARK: - Fortsätt matchen

    /// What a crash left behind: end the recordings nobody goes on with, so
    /// that they are uploaded.
    private func settleLeftOver() {
        let apiUrl = Pairing.shared.credentials?.apiUrl
        let match = inProgress.unfinished(apiUrl: apiUrl)
        // Not while it is unknown which club the phone belongs to.
        if match == nil, apiUrl != nil { inProgress.clear() }
        uploader.finishLeftOver(except: match.flatMap(recordings.recordingId(of:)))
    }

    /// Back into the same match with one tap. Waits for the sändningsmotor by
    /// itself, which may have been shut down meanwhile.
    private func goOn(with match: MatchInProgress.Match) {
        guard let streamId = match.streamId else { return goOnRecordingOnly(match) }
        resumeNote = nil
        resumeTask = Task {
            while !Task.isCancelled {
                do {
                    let info = try await LiveStart.shared.start(
                        name: match.cameraName, opponent: match.opponent, team: match.team,
                        matchId: match.matchId, resumeStreamId: streamId
                    )
                    guard !Task.isCancelled else { return }
                    resumeTask = nil
                    session = matchSession(match, stream: info)
                    return
                } catch APIError.restreamerNotReady {
                    resumeNote = "Sändningsmotorn startar. Matchen fortsätter så fort den är igång, inom 1–3 minuter."
                    try? await Task.sleep(for: Self.pollInterval)
                } catch {
                    guard !Task.isCancelled else { return }
                    resumeNote = startFailure(error)
                    resumeTask = nil
                    return
                }
            }
        }
    }

    /// Why a broadcast could not be started, and what to do instead.
    private func startFailure(_ error: Error) -> String {
        guard error is URLError || error is LiveStart.Failure else { return error.localizedDescription }
        let instead = club.supportsRecordings ? ", eller spela in utan att sända" : ""
        return "Når inte \(club.name). Kontrollera nätet och försök igen\(instead)."
    }

    private func goOnRecordingOnly(_ match: MatchInProgress.Match) {
        resumeTask?.cancel()
        resumeTask = nil
        let next = matchSession(match, stream: nil)
        inProgress.leaveBroadcast()
        LiveStart.shared.giveUp(recovering: match)
        session = next
    }

    private func matchSession(_ match: MatchInProgress.Match, stream: StreamInfo?) -> MatchSession {
        MatchSession(
            stream: stream, matchId: match.matchId, cameraName: match.cameraName,
            team: match.team, opponent: match.opponent, matchDate: match.matchDate,
            continuesRecordingId: recordings.recordingId(of: match), isContinuation: true
        )
    }

    /// The photographer says the match is over: end it at the club too.
    private func endUnfinished(_ match: MatchInProgress.Match) {
        resumeTask?.cancel()
        resumeTask = nil
        // "Fortsätt" may be on its way: what it starts is not wanted.
        resumeNote = nil
        inProgress.clear()
        LiveStart.shared.giveUp(recovering: match)
        uploader.finishLeftOver(except: nil)
    }

    // MARK: - Which match was it?

    /// Once per recording, when there is a network. The upload goes on meanwhile.
    private func askAboutMatch() async {
        guard let apiUrl = Pairing.shared.credentials?.apiUrl else { return }
        var remaining = recordings.recordings
        var days: [String: [ScheduledMatch]] = [:]
        while let recording = MatchQuestion.candidate(remaining, apiUrl: apiUrl) {
            remaining.removeAll { $0.id == recording.id }
            let m = recording.manifest
            guard question == nil, unfinishedMatch == nil, session == nil, !Task.isCancelled else { return }
            if days[m.matchDate] == nil { days[m.matchDate] = await APIService.shared.fetchMatches(on: m.matchDate) }
            guard !Task.isCancelled, question == nil, unfinishedMatch == nil, session == nil,
                  Pairing.shared.credentials?.apiUrl == apiUrl, let matches = days[m.matchDate] else { return }
            guard let current = recordings[recording.id], MatchQuestion.candidate([current], apiUrl: apiUrl) != nil,
                  MatchQuestion.isOpen(team: m.team, opponent: m.opponent, matches: matches) else { continue }
            question = Question(recording: current, matches: matches.filter { $0.source != "camera" })
            return
        }
    }

    /// Today's matches as a choice, with Annan match last for one that is not
    /// in the schedule.
    private var todaysMatchesSection: some View {
        VStack(spacing: 8) {
            HStack {
                Text("Dagens matcher")
                    .font(.caption.bold())
                    .foregroundColor(.white.opacity(0.6))
                    .accessibilityAddTraits(.isHeader)
                Spacer()
            }

            ForEach(todaysMatches) { match in
                MatchChoice(
                    title: "\(match.ownTeam.name) – \(match.opponent.name)",
                    detail: match.detail,
                    badge: match.isLive ? "LIVE" : (match.hasEnded ? "Slut" : nil),
                    isSelected: match.id == selectedMatchId,
                    accent: club.accent,
                    compact: isCompact
                ) {
                    select(match)
                }
                .accessibilityLabel(match.spokenLabel)
            }

            MatchChoice(
                title: "Annan match",
                detail: nil,
                badge: nil,
                isSelected: selectedMatchId == nil,
                accent: club.accent,
                compact: isCompact
            ) {
                chooseManualEntry()
            }
            .accessibilityHint("Skriv in lagen själv")
        }
    }

    /// A team name: typed by hand, or filled in and locked by the chosen match.
    private func teamField(_ label: String, text: Binding<String>) -> some View {
        let fromMatch = selectedMatch != nil
        return TextField(label, text: text)
            .textFieldStyle(.plain)
            .padding(14)
            .padding(.trailing, fromMatch ? 24 : 0)
            .background(Color(white: 0.12))
            .cornerRadius(8)
            .foregroundColor(fromMatch ? .white.opacity(0.6) : .white)
            .autocorrectionDisabled()
            .textInputAutocapitalization(.words)
            .disabled(fromMatch)
            .overlay(alignment: .trailing) {
                if fromMatch {
                    Image(systemName: "lock.fill")
                        .font(.caption)
                        .foregroundColor(.white.opacity(0.4))
                        .padding(.trailing, 14)
                        .accessibilityHidden(true)
                }
            }
            .accessibilityLabel(label)
            .accessibilityHint(fromMatch ? "Från dagens match. Välj Annan match för att ändra." : "")
    }

    /// Fetches today's matches. Runs when the screen appears and when the app
    /// comes back to the foreground; the schedule is set ahead of time, so it
    /// is not polled.
    private func loadMatches() {
        matchesTask?.cancel()
        matchesTask = Task { @MainActor in
            let today = ScheduledMatch.day()
            let apiUrl = Pairing.shared.credentials?.apiUrl
            // What was known last time is there at once, and is all there is
            // in a hall without a network.
            if todaysMatches.isEmpty { show(ScheduleCache.matches(on: today, apiUrl: apiUrl)) }
            let last = ScheduledMatch.day(Date(timeIntervalSinceNow: Double(ScheduleCache.days) * 24 * 3600))
            let fetched = await APIService.shared.fetchMatches(from: today, to: last)
            guard !Task.isCancelled else { return }
            if let fetched, let apiUrl { ScheduleCache.save(fetched, apiUrl: apiUrl) }
            // An unanswered request keeps what was there, as long as it is
            // still today's. A platform without a schedule never has any.
            show((fetched ?? todaysMatches).filter { $0.date == today })
            if fetched != nil { await askAboutMatch() }
        }
    }

    @MainActor
    private func show(_ matches: [ScheduledMatch]) {
        applyMatches(matches.sorted { ($0.time ?? "99:99") < ($1.time ?? "99:99") })
    }

    @MainActor
    private func applyMatches(_ matches: [ScheduledMatch]) {
        todaysMatches = matches
        if let id = selectedMatchId {
            if let match = matches.first(where: { $0.id == id }) {
                // The admin may have corrected a name since it was chosen.
                team = match.ownTeam.name
                opponent = match.opponent.name
            } else {
                leaveMatch()
            }
        }
        // A single match today is almost certainly the one being filmed.
        let open = matches.filter { !$0.hasEnded }
        if selectedMatchId == nil, !prefersManualEntry, open.count == 1 {
            select(open[0])
        }
    }

    private func select(_ match: ScheduledMatch) {
        if selectedMatchId == nil {
            manualTeam = team
            manualOpponent = opponent
        }
        selectedMatchId = match.id
        team = match.ownTeam.name
        opponent = match.opponent.name
    }

    private func chooseManualEntry() {
        prefersManualEntry = true
        leaveMatch()
    }

    /// Back to typing the teams, with what the user had typed before.
    private func leaveMatch() {
        guard selectedMatchId != nil else { return }
        selectedMatchId = nil
        team = manualTeam
        opponent = manualOpponent
    }

    /// Checks every component once, from scratch. Only reads status: the
    /// sändningsmotor is never started from here.
    private func runHealthChecks() {
        healthCheckTasks.forEach { $0.cancel() }
        errorMessage = nil
        backendStatus = .checking
        restreamerStatus = .checking
        websiteStatus = .checking

        healthCheckTasks = [
            Task { await checkBackend() },
            Task { await checkRestreamer() },
            Task {
                // The manifest says where the viewers' page is, so it comes first.
                await club.refresh()
                adoptHomeTeam()
                await checkWebsite()
            }
        ]
    }

    /// Keeps the status list current while this screen is up: the
    /// sändningsmotor starts, finishes starting and shuts itself down after a
    /// match without anyone here pressing anything. Rows keep their last known
    /// status between checks instead of flashing back to "Kontrollerar...".
    private func startPolling() {
        pollTask?.cancel()
        pollTask = Task {
            var round = 0
            while !Task.isCancelled {
                try? await Task.sleep(for: Self.pollInterval)
                guard !Task.isCancelled else { return }
                round += 1
                await checkRestreamer()
                if round % Self.slowPollEvery == 0 {
                    await checkBackend()
                    await checkWebsite()
                }
            }
        }
    }

    @MainActor
    private func checkBackend() async {
        let health = await APIService.shared.checkBackendHealth()
        guard !Task.isCancelled else { return }
        platformVersion = health?.version
        if let health {
            club.platformVersion = health.version
            club.platformFeatures = Set(health.features ?? [])
        }
        if health == nil {
            backendStatus = .unhealthy("Ej nåbar")
        } else if !Club.supports(platformVersion: health?.version) {
            backendStatus = .unhealthy("Behöver uppdateras")
        } else {
            if backendStatus != .healthy {
                // A phone can have a network and still not reach the platform, so
                // nothing else says that what waits can go now (#262, #286).
                Task { await EventOutbox.shared.flush() }
                RecordingUploader.shared.kick()
                if case .unhealthy = backendStatus { loadMatches() }
            }
            backendStatus = .healthy
        }
    }

    @MainActor
    private func checkWebsite() async {
        let ok = await APIService.shared.checkWebsiteHealth(url: club.siteURL)
        guard !Task.isCancelled else { return }
        websiteStatus = ok ? .healthy : .unhealthy("Ej nåbar")
    }

    /// What to do about a red status row, when the row alone does not say.
    private var statusHint: String? {
        switch backendStatus {
        case .unhealthy("Behöver uppdateras"):
            let running = platformVersion.map { "v\($0)" } ?? "en äldre version"
            return "Plattformen kör \(running) och appen behöver minst v\(Club.minimumPlatformVersion). Klubbens ägare uppdaterar den på courtside.apps.osaas.io."
        case .unhealthy:
            return "Når inte \(club.name). Har plattformen tagits bort kan du koppla bort appen under kugghjulet."
        default:
            break
        }
        switch restreamerStatus {
        case .off:
            return "Starta sändningsmotorn när det är dags att sända — det tar 1–3 minuter. Tittarna kan du meddela redan nu."
        case .starting:
            return "Sändningsmotorn startar, det tar 1–3 minuter."
        case .healthy:
            guard let minutes = restreamerShutdownMinutes else { return nil }
            return "Ingen sänder. Sändningsmotorn stängs av automatiskt om \(minutes) min om ingen börjar sända."
        default:
            return nil
        }
    }

    /// Fill in the club's default home team, unless the user has one of their own.
    private func adoptHomeTeam() {
        guard UserDefaults.standard.string(forKey: "courtside_last_team") == nil else { return }
        // A chosen match has its own home team, whenever the club's name arrives.
        if selectedMatchId == nil { team = club.homeTeam } else { manualTeam = club.homeTeam }
    }

    /// Reads the sändningsmotor's state from the backend. Never starts it.
    @MainActor
    private func checkRestreamer() async {
        guard let status = await APIService.shared.checkRestreamerStatus() else {
            guard !Task.isCancelled else { return }
            restreamerStatus = .unhealthy("Ej nåbar")
            restreamerShutdownIn = nil
            return
        }
        guard !Task.isCancelled else { return }

        let state = status.state
        restreamerShutdownIn = status.shutdownInSeconds
        switch state {
        case "running", "stopping":
            // "stopping" is the grace period: nobody is streaming and the
            // backend shuts it down when it runs out, but until then it is up,
            // and a new stream cancels the shutdown.
            restreamerStatus = .healthy
            restreamerStartRequestedAt = nil
        case "starting":
            restreamerStatus = .starting
        case "stopped":
            // A check sent just before the start request can still answer
            // "stopped"; later than that, the start has failed.
            if let requested = restreamerStartRequestedAt {
                guard Date().timeIntervalSince(requested) > 10 else { return }
                restreamerStartRequestedAt = nil
                errorMessage = "Sändningsmotorn kunde inte starta. Försök igen."
            }
            restreamerStatus = .off
        default:
            restreamerStatus = .unhealthy(state)
        }
    }

    /// Asks the backend to start the sändningsmotor. It takes a few minutes;
    /// the regular status checks show when it is ready.
    @MainActor
    private func startRestreamer() async {
        isStartingRestreamer = true
        errorMessage = nil
        let response = await APIService.shared.startRestreamer()
        isStartingRestreamer = false
        guard let response else {
            errorMessage = "Kunde inte starta sändningsmotorn"
            return
        }
        if response.state == "running" {
            restreamerStatus = .healthy
        } else {
            restreamerStartRequestedAt = Date()
            restreamerStatus = .starting
        }
    }

    @MainActor
    private func stopRestreamer() async {
        isStoppingRestreamer = true
        errorMessage = nil
        let result = await APIService.shared.stopRestreamer()
        isStoppingRestreamer = false
        switch result {
        case .stopped:
            restreamerStartRequestedAt = nil
            restreamerShutdownIn = nil
            restreamerStatus = .off
        case .refused(let message):
            errorMessage = message
        case .failed:
            // A lost answer does not mean the stop failed: ask what it is now.
            await checkRestreamer()
            if restreamerStatus == .healthy {
                errorMessage = "Kunde inte stänga av sändningsmotorn"
            }
        }
    }

    @MainActor
    private func notifyViewers() async {
        isNotifying = true
        let teamName = team.trimmingCharacters(in: .whitespaces)
        let opponentName = opponent.trimmingCharacters(in: .whitespaces)
        let matchMessage = [teamName, opponentName]
            .filter { !$0.isEmpty }
            .joined(separator: " vs ")
        do {
            _ = try await APIService.shared.setBroadcastState(
                status: "upcoming",
                message: matchMessage.isEmpty ? nil : matchMessage,
                matchId: selectedMatchId
            )
            hasNotified = true
            isNotifying = false
            showNotifyConfirmation = true
            try? await Task.sleep(nanoseconds: 2_000_000_000)
            showNotifyConfirmation = false
        } catch {
            errorMessage = error is URLError
                ? "Kunde inte meddela tittarna. Kontrollera nätet och försök igen."
                : "Kunde inte meddela tittarna: \(error.localizedDescription)"
            isNotifying = false
        }
    }

    /// The first time, after a word about notifications and Stör ej.
    private func start(_ kind: StartKind) {
        if BeforeFilmingView.isNeeded {
            beforeFilming = kind
        } else {
            begin(kind)
        }
    }

    private func begin(_ kind: StartKind) {
        switch kind {
        case .live: startStream()
        case .recordOnly: startRecordingOnly()
        }
    }

    /// Nothing is asked of the club: it may be out of reach for the whole match.
    private func startRecordingOnly() {
        // A broadcast on its way is not wanted any more.
        startTask?.cancel()
        startTask = nil
        isLoading = false
        LiveStart.shared.giveUp()
        remember()
        session = MatchSession(
            stream: nil,
            matchId: selectedMatchId,
            cameraName: name.trimmingCharacters(in: .whitespaces),
            team: team.trimmingCharacters(in: .whitespaces),
            opponent: opponent.trimmingCharacters(in: .whitespaces),
            matchDate: selectedMatch?.date ?? ScheduledMatch.day()
        )
    }

    /// Fills in the fields next time.
    private func remember() {
        UserDefaults.standard.set(name.trimmingCharacters(in: .whitespaces), forKey: "courtside_last_name")
        // Only typed teams are remembered: they are what Annan match
        // starts from next time.
        if selectedMatchId == nil {
            UserDefaults.standard.set(opponent.trimmingCharacters(in: .whitespaces), forKey: "courtside_last_opponent")
            UserDefaults.standard.set(team.trimmingCharacters(in: .whitespaces), forKey: "courtside_last_team")
        }
    }

    private func startStream() {
        let trimmed = name.trimmingCharacters(in: .whitespaces)
        guard !trimmed.isEmpty else { return }

        isLoading = true
        errorMessage = nil
        let matchId = selectedMatchId

        startTask = Task {
            do {
                let info = try await LiveStart.shared.start(
                    name: trimmed,
                    opponent: opponent.trimmingCharacters(in: .whitespaces),
                    team: team.trimmingCharacters(in: .whitespaces),
                    matchId: matchId
                )
                guard !Task.isCancelled else { return }
                remember()
                session = MatchSession(
                    stream: info,
                    // Typed teams get a match too, made by the platform.
                    matchId: info.matchId ?? matchId,
                    cameraName: trimmed,
                    team: info.homeTeam ?? team.trimmingCharacters(in: .whitespaces),
                    opponent: info.awayTeam ?? opponent.trimmingCharacters(in: .whitespaces),
                    matchDate: selectedMatch?.date ?? ScheduledMatch.day()
                )
            } catch let apiError as APIError {
                guard !Task.isCancelled else { return }
                switch apiError {
                case .matchNotFound(let message):
                    // Removed from the schedule since the list was fetched.
                    // The teams stay filled in, now editable, so starting
                    // again goes ahead as Annan match.
                    errorMessage = message
                    prefersManualEntry = true
                    selectedMatchId = nil
                    loadMatches()
                case .restreamerNotReady(let message):
                    // Show as warning (not critical error) — user just needs to wait
                    errorMessage = message
                    // Re-trigger Restreamer status check to show "starting" status
                    restreamerStatus = .starting
                default:
                    errorMessage = apiError.localizedDescription
                }
            } catch {
                guard !Task.isCancelled else { return }
                errorMessage = startFailure(error)
            }
            isLoading = false
        }
    }
}

/// A line that opens a sheet.
private struct SummaryRow: View {
    let title: String
    let detail: String
    let isWarning: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title)
                        .font(.subheadline)
                        .foregroundColor(.white)
                    Text(detail)
                        .font(.caption)
                        .foregroundColor(isWarning ? .orange : .white.opacity(0.6))
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
                Image(systemName: "chevron.right")
                    .font(.caption)
                    .foregroundColor(.white.opacity(0.4))
                    .accessibilityHidden(true)
            }
            .padding(14)
            .background(Color(white: 0.12))
            .cornerRadius(8)
        }
        .buttonStyle(.plain)
    }
}

private struct StatusRow: View {
    let label: String
    let status: ComponentStatus
    var healthyLabel = "Online"

    var body: some View {
        HStack(spacing: 8) {
            Circle()
                .fill(statusColor)
                .frame(width: 8, height: 8)

            Text(label)
                .font(.caption)
                .foregroundColor(.white.opacity(0.8))

            Spacer()

            if status == .checking || status == .starting {
                ProgressView()
                    .scaleEffect(0.6)
                    .tint(.white.opacity(0.5))
            }

            Text(statusLabel)
                .font(.caption)
                .foregroundColor(statusColor)
        }
    }

    private var statusColor: Color {
        switch status {
        case .checking: return .yellow
        case .healthy: return .green
        case .starting: return .orange
        case .off: return .gray
        case .unhealthy: return .red
        }
    }

    private var statusLabel: String {
        switch status {
        case .checking: return "Kontrollerar..."
        case .healthy: return healthyLabel
        case .starting: return "Startar..."
        case .off: return "Avstängd"
        case .unhealthy(let msg): return msg
        }
    }
}

/// One choice in Dagens matcher: a scheduled match, or Annan match.
private struct MatchChoice: View {
    let title: String
    let detail: String?
    let badge: String?
    let isSelected: Bool
    let accent: Color
    let compact: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 12) {
                Image(systemName: isSelected ? "checkmark.circle.fill" : "circle")
                    .font(.title3)
                    .foregroundColor(isSelected ? accent : .white.opacity(0.4))

                VStack(alignment: .leading, spacing: 2) {
                    Text(title)
                        .font(.subheadline.bold())
                        .foregroundColor(.white)
                        .multilineTextAlignment(.leading)
                    if let detail {
                        Text(detail)
                            .font(.caption)
                            .foregroundColor(.white.opacity(0.6))
                    }
                }

                Spacer(minLength: 0)

                if let badge {
                    Text(badge)
                        .font(.caption2.bold())
                        .foregroundColor(badge == "LIVE" ? .white : .white.opacity(0.6))
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(badge == "LIVE" ? Color.red : Color(white: 0.2))
                        .cornerRadius(3)
                }
            }
            .padding(compact ? 10 : 12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color(white: 0.12))
            .cornerRadius(8)
            .overlay(
                RoundedRectangle(cornerRadius: 8)
                    .stroke(isSelected ? accent : .clear, lineWidth: 2)
            )
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }
}

private extension ScheduledMatch {
    /// Time and place, e.g. "14:00 · Sporthallen".
    var detail: String? {
        let parts = [time, venue]
            .compactMap { $0?.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    var spokenLabel: String {
        var parts = ["\(ownTeam.name) mot \(opponent.name)"]
        if let time, !time.isEmpty { parts.append("klockan \(time)") }
        if let venue, !venue.isEmpty { parts.append(venue) }
        if isLive { parts.append("sänds nu") } else if hasEnded { parts.append("slut") }
        return parts.joined(separator: ", ")
    }
}

/// The club's own logo, or Courtside's until it has one.
private struct ClubLogo: View {
    let url: URL?

    var body: some View {
        if let url {
            AsyncImage(url: url) { phase in
                if let image = phase.image {
                    image.resizable().scaledToFit()
                } else {
                    placeholder
                }
            }
        } else {
            placeholder
        }
    }

    private var placeholder: some View {
        Image("logo")
            .resizable()
            .scaledToFit()
    }
}
