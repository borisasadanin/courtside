import Foundation
import Network

/// Takes connections and says nothing, like a network that has stopped carrying.
final class DeafServer: @unchecked Sendable {
    private let listener: NWListener
    private let queue = DispatchQueue(label: "deaf")
    private let lock = NSLock()
    private var _connections: [NWConnection] = []
    let port: UInt16
    var connections: Int { lock.withLock { _connections.count } }

    init() throws {
        let parameters = NWParameters.tcp
        parameters.requiredInterfaceType = .loopback
        let listener = try NWListener(using: parameters)
        let ready = DispatchSemaphore(value: 0)
        listener.stateUpdateHandler = { if case .ready = $0 { ready.signal() } }
        let accept = Box<((NWConnection) -> Void)?>(nil)
        listener.newConnectionHandler = { accept.value?($0) }
        listener.start(queue: queue)
        _ = ready.wait(timeout: .now() + 5)
        self.listener = listener
        port = listener.port!.rawValue
        accept.value = { [weak self] connection in
            guard let self else { return }
            connection.start(queue: self.queue)
            self.lock.withLock { self._connections.append(connection) }
        }
    }

    func hangUp() { lock.withLock { _connections.forEach { $0.cancel() } } }

    func close() {
        hangUp()
        listener.cancel()
    }
}
