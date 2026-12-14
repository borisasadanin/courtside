/**
 * MPEG-TS, as much of it as the repackaging of a phone's recording needs (#289).
 *
 * The phone's pieces are repackaged one at a time, each by its own run of
 * ffmpeg, sometimes out of order (the highlights first) and sometimes again
 * after a restart. Timestamps survive that: they come from the piece itself.
 * Two things do not, and are handled here:
 *
 *   - Every run starts its continuity counters from zero. HLS requires them to
 *     go on unbroken from one segment to the next (RFC 8216, section 3), and
 *     Safari may drop the packet where they jump. evenCounters() makes each
 *     segment use a whole number of turns of the counter (0–15), so any segment
 *     can follow any other without knowing what came before it.
 *   - Nothing says whether the result is whole. measure() counts what is in a
 *     segment, so a replay is checked before it is swapped in. ffprobe is not
 *     on the server.
 */

const PACKET = 188;
const PAYLOAD = 184;
const CLOCK = 90_000;
const PTS_WRAP = 2 ** 33;

/** What one .ts segment holds. Times in seconds, as stamped in the segment. */
export interface SegmentMeasure {
  videoFrames: number;
  /** The first picture shown, and the end of the last one. */
  videoStart: number;
  videoEnd: number;
  audioFrames: number;
  audioStart: number;
  audioEnd: number;
}

const SAMPLE_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];

interface Packet {
  pid: number;
  /** The first packet of a picture, a run of sound, or a table. */
  unitStart: boolean;
  /** Where the payload starts; 188 when there is none. */
  payloadAt: number;
}

function packetAt(ts: Buffer, at: number): Packet {
  if (ts[at] !== 0x47) throw new Error(`Inte MPEG-TS vid byte ${at}`);
  const control = (ts[at + 3] >> 4) & 3;
  let payloadAt = 4;
  if (control & 2) payloadAt += 1 + ts[at + 4];
  if (!(control & 1) || payloadAt > PACKET) payloadAt = PACKET;
  return { pid: ((ts[at + 1] & 0x1f) << 8) | ts[at + 2], unitStart: (ts[at + 1] & 0x40) !== 0, payloadAt };
}

function checkWhole(ts: Buffer): void {
  if (ts.length === 0 || ts.length % PACKET !== 0) throw new Error("Segmentet är inte hela TS-paket");
}

/** The PTS in a PES header, in ticks, or null when the payload is not one. */
function ptsOf(p: Buffer): number | null {
  if (p.length < 14 || p[0] !== 0 || p[1] !== 0 || p[2] !== 1 || !(p[7] & 0x80)) return null;
  return ((p[9] >> 1) & 7) * 2 ** 30 + (((p[10] << 8) | p[11]) >> 1) * 2 ** 15 + (((p[12] << 8) | p[13]) >> 1);
}

/** Count the pictures and the sound in a segment. Null when it has no picture. */
export function measure(ts: Buffer): SegmentMeasure | null {
  checkWhole(ts);
  const pictures: number[] = [];
  const sound: Buffer[] = [];
  let soundPts: number | null = null;
  const kinds = new Map<number, "video" | "audio">();

  for (let at = 0; at < ts.length; at += PACKET) {
    const { pid, unitStart, payloadAt } = packetAt(ts, at);
    if (payloadAt === PACKET) continue;
    let payload = ts.subarray(at + payloadAt, at + PACKET);
    if (unitStart) {
      const pts = ptsOf(payload);
      if (pts === null) continue;
      const stream = payload[3];
      if (stream >= 0xe0 && stream <= 0xef) {
        kinds.set(pid, "video");
        pictures.push(pts);
      } else if (stream >= 0xc0 && stream <= 0xdf) {
        kinds.set(pid, "audio");
        soundPts ??= pts;
        payload = payload.subarray(9 + payload[8]);
      }
    }
    if (kinds.get(pid) === "audio") sound.push(payload);
  }
  if (pictures.length === 0) return null;

  // The clock wraps after 26 hours; a part is never near that, but a
  // broadcast segment may be.
  const base = pictures[0];
  const near = (pts: number) => (pts - base > PTS_WRAP / 2 ? pts - PTS_WRAP : base - pts > PTS_WRAP / 2 ? pts + PTS_WRAP : pts);
  let first = Infinity;
  let last = -Infinity;
  for (const p of pictures) {
    first = Math.min(first, near(p));
    last = Math.max(last, near(p));
  }
  const frame = pictures.length > 1 ? (last - first) / (pictures.length - 1) : CLOCK / 30;

  const { frames, rate } = countAac(Buffer.concat(sound));
  const audioStart = soundPts === null ? 0 : near(soundPts) / CLOCK;
  return {
    videoFrames: pictures.length,
    videoStart: first / CLOCK,
    videoEnd: (last + frame) / CLOCK,
    audioFrames: frames,
    audioStart,
    audioEnd: frames > 0 ? audioStart + (frames * 1024) / rate : audioStart,
  };
}

/** How many AAC frames an ADTS stream holds. */
function countAac(es: Buffer): { frames: number; rate: number } {
  let frames = 0;
  let rate = 48000;
  for (let at = 0; at + 7 <= es.length; ) {
    if (es[at] !== 0xff || (es[at + 1] & 0xf6) !== 0xf0) break;
    const length = ((es[at + 3] & 3) << 11) | (es[at + 4] << 3) | (es[at + 5] >> 5);
    if (length < 7 || at + length > es.length) break;
    rate = SAMPLE_RATES[(es[at + 2] >> 2) & 15] ?? 48000;
    frames++;
    at += length;
  }
  return { frames, rate };
}

/**
 * The same segment with every stream's continuity counter starting at 0 and
 * ending at 15, so that it fits after any other segment treated the same way.
 *
 * Only packets with a payload count. A stream short of a whole turn gets more
 * of them without more content: the payload of one packet, or of several when
 * they are small, is spread over more, filled up with stuffing, and a table
 * (PAT, PMT) is simply sent again. At most 15 packets per stream, a few kB.
 *
 * A stream with too little in it for that is left short of a turn: a player
 * may stumble on a packet there, which is better than losing the piece.
 */
export function evenCounters(ts: Buffer): Buffer {
  checkWhole(ts);
  const streams = new Map<number, { count: number; table: boolean; packets: Spreadable[] }>();
  for (let at = 0; at < ts.length; at += PACKET) {
    const { pid, unitStart, payloadAt } = packetAt(ts, at);
    if (payloadAt === PACKET) continue;
    const stream = streams.get(pid) ?? { count: 0, table: false, packets: [] };
    streams.set(pid, stream);
    stream.count++;
    const payload = ts.subarray(at + payloadAt, at + PACKET);
    const pes = payload.length >= 3 && payload[0] === 0 && payload[1] === 0 && payload[2] === 1;
    if (unitStart && !pes) stream.table = true;
    // The header with the time in it stays in one packet: not every player
    // puts it together from several.
    const keep = unitStart ? Math.min(payload.length, 9 + (payload[8] ?? 0)) : 1;
    stream.packets.push({ at, unitStart, keep, room: payload.length - keep });
  }

  /** How many more packets each of these becomes, by where it is. */
  const more = new Map<number, number>();
  for (const { count, table, packets } of streams.values()) {
    let missing = (16 - (count % 16)) % 16;
    if (missing === 0) continue;
    if (table) {
      more.set(packets[0].at, missing);
      continue;
    }
    // As few packets as possible, and the first of a picture or a run of sound
    // only when the others do not have enough.
    packets.sort((a, b) => Number(a.unitStart) - Number(b.unitStart) || b.room - a.room);
    for (const p of packets) {
      const n = Math.min(missing, p.room);
      if (n > 0) more.set(p.at, n);
      missing -= n;
      if (missing === 0) break;
    }
  }

  const out: Buffer[] = [];
  const next = new Map<number, number>();
  const emit = (packet: Buffer, pid: number, counts: boolean) => {
    const n = next.get(pid) ?? 0;
    // A packet without payload repeats the last counter (ISO 13818-1, 2.4.3.3).
    packet[3] = (packet[3] & 0xf0) | (counts ? n : (n + 15) & 15);
    if (counts) next.set(pid, (n + 1) & 15);
    out.push(packet);
  };

  for (let at = 0; at < ts.length; at += PACKET) {
    const { pid, payloadAt } = packetAt(ts, at);
    const packet = Buffer.from(ts.subarray(at, at + PACKET));
    const extra = more.get(at) ?? 0;
    const stream = streams.get(pid);
    if (extra === 0 || !stream) {
      emit(packet, pid, payloadAt < PACKET);
    } else if (stream.table) {
      for (let i = 0; i <= extra; i++) emit(Buffer.from(packet), pid, true);
    } else {
      const { keep } = stream.packets.find((p) => p.at === at)!;
      for (const p of spread(packet, payloadAt, extra + 1, keep)) emit(p, pid, true);
    }
  }
  return Buffer.concat(out);
}

interface Spreadable {
  at: number;
  unitStart: boolean;
  /** Bytes that stay in the first packet, and how many there are to spread after them. */
  keep: number;
  room: number;
}

/** One packet's payload over `n` packets, the first with `keep` bytes of it. */
function spread(packet: Buffer, payloadAt: number, n: number, keep: number): Buffer[] {
  const payload = packet.subarray(payloadAt);
  // What the first packet's adaptation field says (the clock, above all) stays in it.
  const field = payloadAt > 5 ? packet.subarray(5, payloadAt) : Buffer.alloc(0);
  const out: Buffer[] = [];
  // The first keeps as little as possible: its field may already be full.
  const rest = Math.ceil((payload.length - keep) / (n - 1));
  let from = 0;
  for (let i = 0; i < n; i++) {
    const left = n - 1 - i;
    const size = i === 0 ? keep : Math.min(rest, payload.length - from - left);
    const p = Buffer.alloc(PACKET, 0xff);
    packet.copy(p, 0, 0, 4);
    if (i > 0) p[1] &= ~0x40;
    p[3] = (packet[3] & 0xc0) | 0x30;
    const fieldLength = PAYLOAD - 1 - size;
    p[4] = fieldLength;
    if (fieldLength > 0) p[5] = 0;
    if (i === 0) field.copy(p, 5);
    payload.copy(p, PACKET - size, from, from + size);
    from += size;
    out.push(p);
  }
  return out;
}
