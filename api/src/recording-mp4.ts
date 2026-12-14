/**
 * One thing in a phone's MP4 pieces that has to be put right before ffmpeg
 * reads them (#258, #289).
 *
 * Apple's writer gives pictures that are shown before they are decoded (it
 * uses B-frames when it may) a negative composition offset. ffmpeg cannot
 * have that: it moves every picture in the file later by the largest such
 * offset it finds. Read piece by piece that is wrong twice: the picture comes
 * up to a tenth of a second after the sound, and a calm piece with smaller
 * offsets is moved less than its neighbours, so the picture jumps at the seam.
 * So the offsets are raised by a fixed amount here, and the whole picture is
 * moved back by the same amount when it is written.
 */

/** Raised by this, or by a multiple of it when one is not enough. Three pictures at 30 per second. */
const STEP_SECONDS = 0.1;

interface Box {
  type: string;
  /** Where the content starts, and where the box ends. */
  at: number;
  end: number;
}

function boxes(b: Buffer, from: number, to: number): Box[] {
  const out: Box[] = [];
  for (let at = from; at + 8 <= to; ) {
    let size = b.readUInt32BE(at);
    let header = 8;
    if (size === 1 && at + 16 <= to) {
      size = Number(b.readBigUInt64BE(at + 8));
      header = 16;
    } else if (size === 0) {
      size = to - at;
    }
    if (size < header || at + size > to) break;
    out.push({ type: b.toString("latin1", at + 4, at + 8), at: at + header, end: at + size });
    at += size;
  }
  return out;
}

function inside(b: Buffer, box: Box | undefined, ...path: string[]): Box | undefined {
  let found = box;
  for (const type of path) found = found && boxes(b, found.at, found.end).find((x) => x.type === type);
  return found;
}

/**
 * What is impossible in a piece's description of its samples, or null. A damaged
 * count or size makes ffmpeg ask for gigabytes and say that memory is out, which
 * is also what it says when the server's is (server-trouble.ts). With `counts` only
 * a list that cannot fit is looked for: a single wrong size often costs no more
 * than that picture, so it is ffmpeg's to judge first.
 */
export function impossibleSizes(piece: Buffer, look: "counts" | "all" = "all"): string | null {
  for (const moof of boxes(piece, 0, piece.length).filter((x) => x.type === "moof")) {
    for (const traf of boxes(piece, moof.at, moof.end).filter((x) => x.type === "traf")) {
      const tfhd = inside(piece, traf, "tfhd");
      if (look === "all" && tfhd && tfhd.end - tfhd.at >= 8) {
        const flags = piece.readUInt32BE(tfhd.at) & 0xffffff;
        // The default size comes after the offset (8 bytes), the description and the duration (4 each).
        const at = tfhd.at + 8 + (flags & 1 ? 8 : 0) + (flags & 2 ? 4 : 0) + (flags & 8 ? 4 : 0);
        if (flags & 0x10 && at + 4 <= tfhd.end && piece.readUInt32BE(at) > piece.length) return "en bild eller ett ljud är större än filen";
      }
      for (const trun of boxes(piece, traf.at, traf.end).filter((x) => x.type === "trun")) {
        if (trun.end - trun.at < 8) return "listan över bilder är avkortad";
        const flags = piece.readUInt32BE(trun.at) & 0xffffff;
        const count = piece.readUInt32BE(trun.at + 4);
        const each = [0x100, 0x200, 0x400, 0x800].filter((f) => flags & f).length * 4;
        const first = trun.at + 8 + (flags & 1 ? 4 : 0) + (flags & 4 ? 4 : 0);
        // Without a line each, every one of them is still at least a byte of the file.
        if (each > 0 ? first + count * each > trun.end : count > piece.length) return `${count} bilder får inte plats`;
        if (look === "counts" || !(flags & 0x200)) continue;
        const size = first + (flags & 0x100 ? 4 : 0);
        for (let i = 0; i < count; i++) if (piece.readUInt32BE(size + i * each) > piece.length) return "en bild eller ett ljud är större än filen";
      }
    }
  }
  return null;
}

/** Ticks per second of each track, by its id. */
export function timescales(init: Buffer): Map<number, number> {
  const out = new Map<number, number>();
  const moov = boxes(init, 0, init.length).find((x) => x.type === "moov");
  if (!moov) return out;
  for (const trak of boxes(init, moov.at, moov.end).filter((x) => x.type === "trak")) {
    const tkhd = inside(init, trak, "tkhd");
    const mdhd = inside(init, trak, "mdia", "mdhd");
    if (!tkhd || !mdhd) continue;
    // Version 1 has 64-bit dates before the fields wanted here.
    const id = init.readUInt32BE(tkhd.at + (init[tkhd.at] === 1 ? 20 : 12));
    out.set(id, init.readUInt32BE(mdhd.at + (init[mdhd.at] === 1 ? 20 : 12)));
  }
  return out;
}

/** Where each composition offset of a trun is, when it may be negative. */
function* signedOffsets(b: Buffer, trun: Box): Generator<number> {
  const flags = b.readUInt32BE(trun.at) & 0xffffff;
  if (b[trun.at] === 0 || !(flags & 0x800)) return;
  const count = b.readUInt32BE(trun.at + 4);
  const before = [0x100, 0x200, 0x400].filter((f) => flags & f).length * 4;
  let at = trun.at + 8 + (flags & 1 ? 4 : 0) + (flags & 4 ? 4 : 0);
  for (let i = 0; i < count; i++, at += before + 4) {
    if (at + before + 4 > trun.end) return;
    yield at + before;
  }
}

/**
 * Raise the piece's composition offsets, in place, so that none is negative.
 * Returns how many seconds the picture must be moved back: 0 when nothing was
 * changed. Only the picture has such offsets.
 */
export function raiseOffsets(init: Buffer, piece: Buffer): number {
  const scales = timescales(init);
  const runs: { at: number; scale: number }[] = [];
  let lowest = 0;
  for (const moof of boxes(piece, 0, piece.length).filter((x) => x.type === "moof")) {
    for (const traf of boxes(piece, moof.at, moof.end).filter((x) => x.type === "traf")) {
      const tfhd = inside(piece, traf, "tfhd");
      const scale = tfhd && scales.get(piece.readUInt32BE(tfhd.at + 4));
      if (!scale) continue;
      for (const trun of boxes(piece, traf.at, traf.end).filter((x) => x.type === "trun")) {
        for (const at of signedOffsets(piece, trun)) {
          runs.push({ at, scale });
          lowest = Math.min(lowest, piece.readInt32BE(at) / scale);
        }
      }
    }
  }
  if (lowest === 0) return 0;
  const raise = Math.ceil(-lowest / STEP_SECONDS - 1e-6) * STEP_SECONDS;
  for (const { at, scale } of runs) piece.writeInt32BE(piece.readInt32BE(at) + Math.round(raise * scale), at);
  return raise;
}
