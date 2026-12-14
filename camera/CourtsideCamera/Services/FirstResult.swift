import Foundation

/// What `work` gives, or nil if it takes too long. The work itself goes on: it
/// is for things that will be done anyway, where only the screen cannot wait.
@MainActor
func firstResult<T: Sendable>(within seconds: Double, of work: @escaping @MainActor () async -> T) async -> T? {
    let (results, continuation) = AsyncStream.makeStream(of: T?.self)
    Task { continuation.yield(await work()) }
    let limit = Task {
        try? await Task.sleep(for: .seconds(seconds))
        continuation.yield(nil)
    }
    defer { limit.cancel() }
    for await result in results { return result }
    return nil
}
