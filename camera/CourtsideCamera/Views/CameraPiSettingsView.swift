import SwiftUI

/// Local identity selection; scanning never connects to a device.
struct CameraPiSettingsView: View {
    @State private var pairing: CameraPiPairing?
    @State private var state = CameraPiPairingState()
    @State private var scanning = false
    @State private var candidate: CameraPiDevice?
    @State private var error: String?

    var body: some View {
        List {
            Section("Vald resultattavla") {
                Button { perform { try $0.select(nil) } } label: {
                    selectionLabel("Ingen Pi", selected: state.selectedID == nil)
                }
                ForEach(state.devices, id: \.deviceID) { device in
                    Button { perform { try $0.select(device.deviceID) } } label: {
                        selectionLabel(device.name, selected: state.selectedID == device.deviceID)
                    }
                    .swipeActions {
                        Button("Glöm", role: .destructive) { perform { try $0.forget(device.deviceID) } }
                    }
                }
            }
            Section {
                Button("Skanna Pi:ns QR-kod") {
                    Task {
                        if await QRScannerView.requestAccess() { scanning = true }
                        else { error = "Ge appen tillgång till kameran i Inställningar för att skanna." }
                    }
                }
                Text("Valet sparas på telefonen. Svep på en sparad Pi för att glömma den.")
                    .font(.footnote)
            }
        }
        .navigationTitle("Resultattavlans Pi")
        .onAppear {
            do { let value = try CameraPiPairing(); pairing = value; state = value.state }
            catch { self.error = "Kunde inte läsa sparade Pi-enheter." }
        }
        .sheet(isPresented: $scanning) {
            NavigationStack {
                QRScannerView { payload in
                    scanning = false
                    do { candidate = try CameraPiPairing.parseQR(payload) }
                    catch { self.error = "QR-koden innehåller inte en giltig Pi-identitet." }
                }
                .ignoresSafeArea(edges: .bottom)
                .navigationTitle("Skanna Pi")
                .toolbar { Button("Avbryt") { scanning = false } }
            }
        }
        .alert("Spara Pi?", isPresented: Binding(get: { candidate != nil }, set: { if !$0 { candidate = nil } })) {
            Button("Spara") {
                if let device = candidate { perform { try $0.remember(device) } }
                candidate = nil
            }
            Button("Avbryt", role: .cancel) { candidate = nil }
        } message: {
            Text("Kontrollera att \(candidate?.name ?? "") är rätt enhet. Välj den sedan i listan.")
        }
        .alert("Pi-inställningar", isPresented: Binding(get: { error != nil }, set: { if !$0 { error = nil } })) {
            Button("OK", role: .cancel) { error = nil }
        } message: { Text(error ?? "") }
    }

    private func selectionLabel(_ title: String, selected: Bool) -> some View {
        HStack { Text(title); Spacer(); if selected { Image(systemName: "checkmark") } }
    }

    private func perform(_ action: (CameraPiPairing) throws -> Void) {
        guard let pairing else { error = "Sparade Pi-enheter är inte tillgängliga."; return }
        do { try action(pairing); state = pairing.state }
        catch { self.error = "Ändringen kunde inte sparas. Kontrollera identiteten eller försök igen." }
    }
}
