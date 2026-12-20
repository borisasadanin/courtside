/** A video segment that carries the hall's scoreboard, byte by byte as ffmpeg's HLS would have it. */
import { SCOREBOARD_UUID } from "../scoreboard.js";

/** An SEI message of user data, with H.264's escapes. */
export function sei(text: string, uuid = SCOREBOARD_UUID): Buffer {
  const body = Buffer.concat([uuid, Buffer.from(text)]);
  const raw = [5, ...Array<number>(Math.floor(body.length / 255)).fill(255), body.length % 255, ...body, 0x80];
  const out = [6];
  let zeros = 0;
  for (const b of raw) {
    if (zeros >= 2 && b <= 3) { out.push(3); zeros = 0; }
    out.push(b);
    zeros = b === 0 ? zeros + 1 : 0;
  }
  return Buffer.from(out);
}

const START = Buffer.from([0, 0, 0, 1]);

/** One picture: access unit delimiter, SEI, and a slice of nothing in particular. */
function picture(nals: Buffer[]): Buffer {
  return Buffer.concat([START, Buffer.from([9, 0xf0]), ...nals.flatMap((n) => [START, n]), START, Buffer.from([0x65]), Buffer.alloc(400, 0xab)]);
}

function packets(pid: number, pts: number, streamId: number, data: Buffer): Buffer[] {
  const pes = Buffer.concat([
    Buffer.from([0, 0, 1, streamId, 0, 0, 0x80, 0x80, 5,
      0x21 | (Math.floor(pts / 2 ** 30) << 1), (pts >> 22) & 0xff, ((pts >> 14) & 0xfe) | 1, (pts >> 7) & 0xff, ((pts << 1) & 0xfe) | 1]),
    data,
  ]);
  const out: Buffer[] = [];
  for (let at = 0; at < pes.length; at += 184) {
    const part = pes.subarray(at, at + 184);
    const stuffing = 184 - part.length;
    const head = [0x47, (at === 0 ? 0x40 : 0) | (pid >> 8), pid & 0xff, stuffing ? 0x30 : 0x10];
    const field = stuffing === 0 ? [] : stuffing === 1 ? [0] : [stuffing - 1, 0, ...Array<number>(stuffing - 2).fill(0xff)];
    out.push(Buffer.concat([Buffer.from([...head, ...field]), part]));
  }
  return out;
}

/**
 * Pictures 200 ms apart from `startPts`, each with a message, text as it is or
 * an object as JSON. Null is a picture without one. Sound in between, as in a real segment.
 */
export function segment(messages: (object | string | Buffer | null)[], { startPts = 126_000, order }: { startPts?: number; order?: number[] } = {}): Buffer {
  const out: Buffer[] = [];
  messages.forEach((m, i) => {
    const nals = m === null ? [] : [Buffer.isBuffer(m) ? m : sei(typeof m === "string" ? m : JSON.stringify(m))];
    const pts = (startPts + (order?.[i] ?? i) * 18_000) % 2 ** 33;
    out.push(...packets(256, pts, 0xe0, picture(nals)), ...packets(257, pts, 0xc0, Buffer.alloc(100, 0xff)));
  });
  return Buffer.concat(out);
}
