import SwiftUI
import AVFoundation

/// First run: connect this phone to a club.
///
/// The club's admin view shows a QR code holding its address and a short-lived
/// code. Scanning it is the whole setup — no URL to type, no key to copy, and
/// nothing about the club compiled into the app.
struct PairingView: View {
    @StateObject private var pairing = Pairing.shared

    @ObservedObject private var store = RecordingStore.shared
    @State private var showRecordings = false
    @State private var showManualEntry = false
    @State private var manualUrl = PairingStore.shared.lastApiUrl ?? ""
    /// A camera that has paired before already knows its club's address, so
    /// the form asks only for the code until someone wants to change it.
    @State private var editingUrl = PairingStore.shared.lastApiUrl == nil
    @State private var manualCode = ""
    /// The address came from an invite link; only the code is left to type.
    @State private var fromInvite = false
    @FocusState private var codeFocused: Bool
    @State private var isPairing = false
    @State private var error: String?
    @State private var scannerAuthorised: Bool?

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()

            VStack(spacing: 24) {
                header

                if let lost = pairing.lostMessage {
                    Label(lost, systemImage: "link.badge.minus")
                        .font(.footnote)
                        .foregroundStyle(.orange)
                        .multilineTextAlignment(.leading)
                        .padding(12)
                        .background(Color(white: 0.1))
                        .cornerRadius(8)
                        .padding(.horizontal, 32)
                }

                if showManualEntry {
                    manualForm
                } else {
                    scanner
                }

                if let error {
                    Text(error)
                        .font(.footnote)
                        .foregroundStyle(.red)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 32)
                }

                Button(showManualEntry ? "Skanna i stället" : "Skriv in koden manuellt") {
                    withAnimation { showManualEntry.toggle() }
                    error = nil
                }
                .font(.subheadline)
                .foregroundStyle(.secondary)

                // Left from a club this camera was disconnected from. They can
                // still be seen and deleted, and are uploaded when it is back.
                if store.recordings.contains(where: \.hasFiles) {
                    Button("Inspelningar på telefonen") { showRecordings = true }
                        .font(.subheadline)
                }

                Spacer(minLength: 0)
            }
            .padding(.top, 48)

            if isPairing {
                Color.black.opacity(0.6).ignoresSafeArea()
                ProgressView("Parar…").tint(.white).foregroundStyle(.white)
            }
        }
        .sheet(isPresented: $showRecordings) { RecordingsView() }
        // A link from the phone's camera, whether it launched the app or
        // arrived while this screen was already open.
        .onReceive(pairing.$incoming) { link in
            guard let link, !isPairing else { return }
            pairing.incoming = nil
            Task { await pair(url: link.apiUrl, code: link.code) }
        }
        // An invite link: the club's address, and the code still to type.
        .onReceive(pairing.$prefillUrl) { address in
            guard let address, !isPairing else { return }
            pairing.prefillUrl = nil
            prefill(address)
        }
    }

    private func prefill(_ address: String) {
        manualUrl = address
        editingUrl = false
        fromInvite = true
        error = nil
        withAnimation { showManualEntry = true }
        // After the form has appeared, so the keyboard comes up on the code.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { codeFocused = true }
    }

    private var header: some View {
        VStack(spacing: 8) {
            Text("Anslut till din klubb")
                .font(.title2.bold())
                .foregroundStyle(.white)
            Text("Öppna klubbens adminvy och välj \u{201C}Lägg till kamera\u{201D}.")
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 32)
            // The app does nothing on its own, so say what it belongs to and
            // where to start — for a new user and for App Review alike.
            Link("Har ni ingen Courtside än? Starta en på courtside.apps.osaas.io",
                 destination: URL(string: "https://courtside.apps.osaas.io")!)
                .font(.footnote)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 32)
        }
    }

    private var scanner: some View {
        Group {
            if scannerAuthorised == false {
                VStack(spacing: 12) {
                    Text("Kameratillstånd krävs för att skanna.")
                        .foregroundStyle(.secondary)
                    Button("Skriv in koden manuellt") { showManualEntry = true }
                        .buttonStyle(.borderedProminent)
                }
                .frame(maxWidth: .infinity, minHeight: 280)
            } else {
                QRScannerView { payload in
                    handleScan(payload)
                }
                .frame(width: 280, height: 280)
                .clipShape(RoundedRectangle(cornerRadius: 16))
                .overlay(
                    RoundedRectangle(cornerRadius: 16)
                        .stroke(Color.white.opacity(0.3), lineWidth: 2)
                )
            }
        }
        .task {
            if scannerAuthorised == nil {
                scannerAuthorised = await QRScannerView.requestAccess()
            }
        }
    }

    private var manualForm: some View {
        VStack(spacing: 16) {
            VStack(alignment: .leading, spacing: 6) {
                Text("Klubbens adress").font(.caption).foregroundStyle(.secondary)
                if editingUrl {
                    TextField("klubb.apps.osaas.io", text: $manualUrl)
                        .textContentType(.URL)
                        .keyboardType(.URL)
                        .autocapitalization(.none)
                        .disableAutocorrection(true)
                        .textFieldStyle(.roundedBorder)
                } else {
                    HStack {
                        Text(manualUrl.replacingOccurrences(of: "^https?://", with: "", options: .regularExpression))
                            .foregroundStyle(.white)
                            .lineLimit(1)
                            .truncationMode(.middle)
                        Spacer()
                        Button("Ändra") { editingUrl = true }
                            .font(.subheadline)
                    }
                }
            }
            VStack(alignment: .leading, spacing: 6) {
                Text("Parningskod").font(.caption).foregroundStyle(.secondary)
                TextField("ABCD-2345", text: $manualCode)
                    .autocapitalization(.allCharacters)
                    .disableAutocorrection(true)
                    .textFieldStyle(.roundedBorder)
                    .focused($codeFocused)
                if fromInvite {
                    Text("Skriv in koden som står i inbjudan du fick.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
            Button("Anslut") {
                Task { await pair(url: manualUrl, code: manualCode) }
            }
            .buttonStyle(.borderedProminent)
            .disabled(manualUrl.isEmpty || manualCode.isEmpty || isPairing)
            .frame(minHeight: 44)
        }
        .padding(.horizontal, 32)
    }

    private func handleScan(_ payload: String) {
        guard !isPairing else { return }
        guard let parsed = Pairing.parse(payload: payload) else {
            // An invite's QR code holds only the club's address.
            if let address = Pairing.parseAddress(payload: payload) {
                prefill(address)
                return
            }
            error = "Det där var inte en parningskod."
            return
        }
        Task { await pair(url: parsed.apiUrl, code: parsed.code) }
    }

    private func pair(url: String, code: String) async {
        isPairing = true
        error = nil
        defer { isPairing = false }
        do {
            try await pairing.pair(apiUrl: url, code: code, deviceName: "")
        } catch {
            self.error = error.localizedDescription
        }
    }
}

// MARK: - QR scanner

/// Thin wrapper over AVCaptureMetadataOutput. Reports each distinct payload once.
struct QRScannerView: UIViewControllerRepresentable {
    let onFound: (String) -> Void

    static func requestAccess() async -> Bool {
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized: return true
        case .notDetermined: return await AVCaptureDevice.requestAccess(for: .video)
        default: return false
        }
    }

    func makeUIViewController(context: Context) -> ScannerController {
        let controller = ScannerController()
        controller.onFound = onFound
        return controller
    }

    func updateUIViewController(_ controller: ScannerController, context: Context) {}

    final class ScannerController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
        var onFound: ((String) -> Void)?

        private let session = AVCaptureSession()
        private var preview: AVCaptureVideoPreviewLayer?
        private var lastPayload: String?

        override func viewDidLoad() {
            super.viewDidLoad()
            view.backgroundColor = .black

            guard let device = AVCaptureDevice.default(for: .video),
                  let input = try? AVCaptureDeviceInput(device: device),
                  session.canAddInput(input)
            else { return }
            session.addInput(input)

            let output = AVCaptureMetadataOutput()
            guard session.canAddOutput(output) else { return }
            session.addOutput(output)
            output.setMetadataObjectsDelegate(self, queue: .main)
            output.metadataObjectTypes = [.qr]

            let layer = AVCaptureVideoPreviewLayer(session: session)
            layer.videoGravity = .resizeAspectFill
            view.layer.addSublayer(layer)
            preview = layer
        }

        override func viewDidLayoutSubviews() {
            super.viewDidLayoutSubviews()
            preview?.frame = view.bounds
        }

        override func viewWillAppear(_ animated: Bool) {
            super.viewWillAppear(animated)
            guard !session.isRunning else { return }
            // startRunning blocks; keep it off the main thread.
            Task.detached { [session] in session.startRunning() }
        }

        override func viewWillDisappear(_ animated: Bool) {
            super.viewWillDisappear(animated)
            if session.isRunning { session.stopRunning() }
        }

        func metadataOutput(
            _ output: AVCaptureMetadataOutput,
            didOutput metadataObjects: [AVMetadataObject],
            from connection: AVCaptureConnection
        ) {
            guard let object = metadataObjects.first as? AVMetadataMachineReadableCodeObject,
                  let payload = object.stringValue,
                  payload != lastPayload
            else { return }
            lastPayload = payload
            onFound?(payload)
        }
    }
}
