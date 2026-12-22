import Foundation
import CoreBluetooth
import Security

/// One authenticated request at a time, confined to the main queue.
final class CameraPiBLE: NSObject, CBCentralManagerDelegate, CBPeripheralDelegate {
    static let service = CBUUID(string: "9A82F100-3C20-4D57-AF03-3B9E6C17A001")
    static let challenge = CBUUID(string: "9A82F101-3C20-4D57-AF03-3B9E6C17A001")
    static let response = CBUUID(string: "9A82F102-3C20-4D57-AF03-3B9E6C17A001")
    enum Status { case disconnected, connecting, reading, connected, unavailable }
    enum Failure: Error { case unavailable, busy, timeout, invalidResponse, random }
    private struct Envelope: Decodable { let payload: Data; let signature: Data }
    private let pairing: CameraPiPairing
    private var central: CBCentralManager!
    private var peripheral: CBPeripheral?
    private var writeCharacteristic: CBCharacteristic?
    private var readCharacteristic: CBCharacteristic?
    private var selected: CameraPiDevice?
    private var nonce = ""
    private var returningProof = false
    private var sent: Double = 0
    private var completion: ((Result<CameraPiWiFi.Reading, Error>) -> Void)?
    private var timeout: DispatchWorkItem?
    private(set) var status: Status = .disconnected

    init(pairing: CameraPiPairing) {
        self.pairing = pairing
        super.init()
        central = CBCentralManager(delegate: self, queue: .main, options: [CBCentralManagerOptionShowPowerAlertKey: false])
    }

    func read(challenge: String? = nil, completion: @escaping (Result<CameraPiWiFi.Reading, Error>) -> Void) {
        dispatchPrecondition(condition: .onQueue(.main))
        guard self.completion == nil else { completion(.failure(Failure.busy)); return }
        guard central.state == .poweredOn, let device = pairing.selected,
              let id = device.bluetoothID.flatMap(UUID.init(uuidString:)),
              let found = central.retrievePeripherals(withIdentifiers: [id]).first else {
            status = .unavailable; completion(.failure(Failure.unavailable)); return
        }
        if let challenge {
            guard Data(base64Encoded: challenge)?.count == 16 else { completion(.failure(Failure.invalidResponse)); return }
            nonce = challenge
        } else {
            var bytes = [UInt8](repeating: 0, count: 16)
            guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else {
                completion(.failure(Failure.random)); return
            }
            nonce = Data(bytes).base64EncodedString()
        }
        returningProof = challenge != nil
        selected = device
        self.completion = completion
        peripheral = found
        found.delegate = self
        status = .connecting
        let work = DispatchWorkItem { [weak self] in self?.finish(.failure(Failure.timeout)) }
        timeout = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 5, execute: work)
        central.connect(found)
    }

    func disconnect() { dispatchPrecondition(condition: .onQueue(.main)); finish(.failure(Failure.unavailable)) }
    private func finish(_ result: Result<CameraPiWiFi.Reading, Error>) {
        timeout?.cancel(); timeout = nil
        let callback = completion; completion = nil
        if let peripheral { central.cancelPeripheralConnection(peripheral) }
        peripheral = nil; writeCharacteristic = nil; readCharacteristic = nil; selected = nil
        status = .disconnected
        callback?(result)
    }
    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        if central.state != .poweredOn { if completion != nil { finish(.failure(Failure.unavailable)) }; status = .unavailable }
    }
    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        guard peripheral === self.peripheral, completion != nil else { return }
        peripheral.discoverServices([Self.service])
    }
    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) { if peripheral === self.peripheral { finish(.failure(error ?? Failure.unavailable)) } }
    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) { if peripheral === self.peripheral { finish(.failure(error ?? Failure.unavailable)) } }
    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        guard peripheral === self.peripheral, completion != nil else { return }
        guard error == nil, let service = peripheral.services?.first(where: { $0.uuid == Self.service }) else { finish(.failure(error ?? Failure.invalidResponse)); return }
        peripheral.discoverCharacteristics([Self.challenge, Self.response], for: service)
    }
    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        guard peripheral === self.peripheral, completion != nil else { return }
        guard error == nil, let write = service.characteristics?.first(where: { $0.uuid == Self.challenge && $0.properties.contains(.write) }),
              let read = service.characteristics?.first(where: { $0.uuid == Self.response && $0.properties.contains(.read) }),
              pairing.selected == selected, let data = Data(base64Encoded: nonce) else { finish(.failure(error ?? Failure.invalidResponse)); return }
        writeCharacteristic = write; readCharacteristic = read; status = .reading
        sent = ProcessInfo.processInfo.systemUptime
        peripheral.writeValue(data, for: write, type: .withResponse)
    }
    func peripheral(_ peripheral: CBPeripheral, didWriteValueFor characteristic: CBCharacteristic, error: Error?) {
        guard peripheral === self.peripheral, completion != nil, characteristic === writeCharacteristic else { return }
        guard error == nil, let readCharacteristic else { finish(.failure(error ?? Failure.invalidResponse)); return }
        peripheral.readValue(for: readCharacteristic)
    }
    func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
        guard peripheral === self.peripheral, completion != nil, characteristic === readCharacteristic else { return }
        do {
            guard error == nil, pairing.selected == selected, let data = characteristic.value else { throw error ?? Failure.invalidResponse }
            let envelope = try JSONDecoder().decode(Envelope.self, from: data)
            let payload = try pairing.verify(payload: envelope.payload, signature: envelope.signature, nonce: nonce)
            let sample = try JSONDecoder().decode(CameraPiSample.self, from: payload)
            guard sample.sampleId >= 0, sample.sampleTimeMs >= 0, sample.replyTimeMs >= sample.sampleTimeMs else { throw Failure.invalidResponse }
            finish(.success(.init(sample: sample, sent: sent, received: ProcessInfo.processInfo.systemUptime,
                                  payload: returningProof ? payload : nil, signature: returningProof ? envelope.signature : nil)))
        } catch { finish(.failure(error)) }
    }
}
