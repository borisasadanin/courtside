import Foundation

/// Writing that survives a crash and a phone that dies.
enum SafeFile {
    /// Writes `data` so that the file is either the old one or the whole new one.
    ///
    /// `.atomic` alone promises that only as long as the phone keeps running: the
    /// new name can reach the disk before what is in the file does, and a battery
    /// that runs out then leaves a file of nothing. So the contents go first.
    ///
    /// - Parameters:
    ///   - backup: where the file that was there before is kept.
    ///   - flushed: wait until it has left the disk's own memory too. Takes longer,
    ///     so only at the moments that matter.
    static func write(_ data: Data, to url: URL, backup: URL? = nil, flushed: Bool = false) throws {
        let new = url.appendingPathExtension("new")
        do {
            try data.write(to: new, options: .completeFileProtectionUntilFirstUserAuthentication)
            let file = open(new.path, O_RDONLY)
            if file >= 0 {
                // Best effort: a file system that cannot is no reason to lose the data.
                if fcntl(file, flushed ? F_FULLFSYNC : F_BARRIERFSYNC) != 0 { fsync(file) }
                close(file)
            }
            if let backup, access(url.path, F_OK) == 0 {
                // A second name for the old file, so that there is never a moment without one.
                unlink(backup.path)
                link(url.path, backup.path)
            }
            guard rename(new.path, url.path) == 0 else {
                let code = errno
                throw NSError(domain: NSPOSIXErrorDomain, code: Int(code), userInfo: [NSFilePathErrorKey: url.path])
            }
        } catch {
            unlink(new.path)
            throw error
        }
    }
}
