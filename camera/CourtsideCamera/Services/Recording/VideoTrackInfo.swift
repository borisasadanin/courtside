import Foundation

/// Reads from a piece itself where in the part it belongs. Only needed after a
/// crash, for a piece that was written but not yet in the manifest.
struct VideoTrackInfo {
    private let id: UInt32
    private let timescale: Double
    private let defaultDuration: UInt32

    init?(initSegment data: Data) {
        let bytes = Bytes(data)
        guard let moov = bytes.boxes().first(where: { $0.type == "moov" }) else { return nil }
        let video = moov.boxes().first { trak in
            trak.type == "trak" && trak.find("mdia", "hdlr")?.text(at: 8) == "vide"
        }
        guard let video, let header = video.find("tkhd"), let media = video.find("mdia", "mdhd"),
              let id = header.uint32(at: header.uint8(at: 0) == 1 ? 20 : 12),
              let timescale = media.uint32(at: media.uint8(at: 0) == 1 ? 20 : 12), timescale > 0
        else { return nil }
        self.id = id
        self.timescale = Double(timescale)
        defaultDuration = moov.find("mvex")?.boxes()
            .first { $0.type == "trex" && $0.uint32(at: 4) == id }?.uint32(at: 12) ?? 0
    }

    /// Where the picture in a piece begins and how long it lasts, in seconds.
    /// Nil for a file that is not whole.
    func span(of piece: Data) -> (start: Double, duration: Double)? {
        let boxes = Bytes(piece).boxes()
        guard boxes.contains(where: { $0.type == "mdat" }) else { return nil }
        var start: UInt64?
        var duration: UInt64 = 0
        for moof in boxes where moof.type == "moof" {
            for traf in moof.boxes() where traf.type == "traf" {
                guard let header = traf.find("tfhd"), header.uint32(at: 4) == id, let flags = header.uint32(at: 0),
                      let time = traf.find("tfdt") else { continue }
                if start == nil {
                    start = time.uint8(at: 0) == 1 ? time.uint64(at: 4) : time.uint32(at: 4).map(UInt64.init)
                }
                var each = defaultDuration
                if flags & 0x8 != 0 {
                    let offset = 8 + (flags & 0x1 != 0 ? 8 : 0) + (flags & 0x2 != 0 ? 4 : 0)
                    each = header.uint32(at: offset) ?? each
                }
                for run in traf.boxes() where run.type == "trun" {
                    guard let flags = run.uint32(at: 0), let count = run.uint32(at: 4) else { return nil }
                    guard flags & 0x100 != 0 else {
                        duration += UInt64(count) * UInt64(each)
                        continue
                    }
                    let first = 8 + (flags & 0x1 != 0 ? 4 : 0) + (flags & 0x4 != 0 ? 4 : 0)
                    let size = [0x100, 0x200, 0x400, 0x800].filter { flags & UInt32($0) != 0 }.count * 4
                    for i in 0..<Int(count) {
                        guard let value = run.uint32(at: first + i * size) else { return nil }
                        duration += UInt64(value)
                    }
                }
            }
        }
        guard let start, duration > 0 else { return nil }
        return (Double(start) / timescale, Double(duration) / timescale)
    }

    /// The contents of an MP4 box.
    private struct Bytes {
        let type: String
        private let data: Data

        init(_ data: Data, type: String = "") {
            self.data = data
            self.type = type
        }

        /// The boxes inside, up to the first that is not whole.
        func boxes() -> [Bytes] {
            var result: [Bytes] = []
            var offset = 0
            while let size32 = uint32(at: offset), let type = text(at: offset + 4) {
                var header = 8
                var size = UInt64(size32)
                if size == 1 {
                    guard let large = uint64(at: offset + 8) else { break }
                    (header, size) = (16, large)
                }
                guard size >= UInt64(header), size <= UInt64(data.count - offset) else { break }
                let from = data.startIndex + offset
                result.append(Bytes(data[(from + header)..<(from + Int(size))], type: type))
                offset += Int(size)
            }
            return result
        }

        func find(_ path: String...) -> Bytes? {
            path.reduce(self) { box, type in box?.boxes().first { $0.type == type } }
        }

        func uint8(at offset: Int) -> UInt8? {
            offset >= 0 && offset < data.count ? data[data.startIndex + offset] : nil
        }

        func uint32(at offset: Int) -> UInt32? {
            guard offset >= 0, offset + 4 <= data.count else { return nil }
            return (0..<4).reduce(0) { $0 << 8 | UInt32(data[data.startIndex + offset + $1]) }
        }

        func uint64(at offset: Int) -> UInt64? {
            guard let high = uint32(at: offset), let low = uint32(at: offset + 4) else { return nil }
            return UInt64(high) << 32 | UInt64(low)
        }

        func text(at offset: Int) -> String? {
            guard offset >= 0, offset + 4 <= data.count else { return nil }
            let from = data.startIndex + offset
            return String(bytes: data[from..<(from + 4)], encoding: .isoLatin1)
        }
    }
}
