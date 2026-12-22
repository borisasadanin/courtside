import { SILENT_AFTER_S } from "../../web/modules/scoreboard-rules.js";

/**
 * The hall's scoreboard, carried inside the video.
 *
 * A camera next to the scoreboard reads score, period and match clock and
 * sends the figures to the phone that films. The phone puts them in the
 * picture they belong to, as an SEI message in the H.264 stream (type 5, user
 * data, known by its UUID). They follow the picture untouched through RTMP,
 * Restreamer and HLS, so nothing has to be lined up by the clock here.
 *
 * About five times a second a picture carries the whole state as JSON:
 *
 *   { "v": 1, "s": 1, "h": [46, 1200], "b": [41, 90000], "p": [4, 90000],
 *     "k": [4259, -1, 10, 350] }
 *
 *   h, b, p  the board's home score, away score and period, each with how many
 *            milliseconds before this picture it was first shown. A figure is
 *            only trusted after several readings, when its picture has already
 *            been sent; the age tells which one it was.
 *   k        the match clock: what it showed in hundredths of a second, which
 *            way it goes (-1, 0 or 1), its step, and how long ago that was. The
 *            step is 100 when the board shows minutes and seconds, 10 when it
 *            shows seconds and the tenth is certain, 1 when the hundredth is too.
 *   s        1 when the phone knows the time between the two cameras.
 *   f        1 when the board's home team is the opponent: an away match.
 *   m        optional match time in milliseconds at this frame. Null says
 *            the camera supports this mapping but cannot provide it here.
 *
 * A figure that cannot be read is null.
 *
 * Here that becomes one record per segment with the changes in it, each at a
 * time counted from the segment's first picture. A record depends on nothing
 * but its own segment. The times can be negative: the change was in a picture
 * before this segment.
 */
/** Marks our SEI messages: ec094d3c-c32f-5daa-933b-7ed9117a5c7e. The phone uses the same. */
export const SCOREBOARD_UUID = Buffer.from("ec094d3cc32f5daa933b7ed9117a5c7e", "hex");

/** A change is told at most this long after its picture. Older ones count as this old. */
export const MAX_AGE_S = 10;
/** The player counts the clock itself; told again only when it would be this wrong. */
const CLOCK_TOLERANCE = 6; // hundredths of a second

/** [hundredths shown, direction, step, when it showed that (s from the segment's first picture)] */
export type ClockState = [number, -1 | 0 | 1, 1 | 10 | 100, number];
export type ScoreboardChange =
  | [number, "own" | "opponent" | "period", number | null]
  | [number, "clock", ClockState | null]
  | [number, "synced", boolean];

/** What one segment says about the scoreboard. */
export interface SegmentScoreboard {
  /** The segment's name in storage, as in the playlist ("p1_abc12.ts"). */
  file: string;
  /** When in the segment the scoreboard was last heard of (s). */
  last: number;
  changes: ScoreboardChange[];
  /** An admin asked to show the large result at the start of this segment. */
  card?: true;
  /** Frame position in the segment (s), and its match time (ms), when known. */
  matchAnchors?: [number, number | null][];
}

const PACKET = 188;
const CLOCK = 90_000;
const PTS_WRAP = 2 ** 33;
/** SEI comes before the picture itself, so the start of each picture is enough. */
const HEAD_BYTES = 8 * 1024;
const MAX_MESSAGE = 512;

/** A segment's record, or null when it carries no scoreboard. Never throws. */
export function scoreboardOf(ts: Buffer, file: string): SegmentScoreboard | null {
  try {
    const messages = readMessages(ts);
    return messages.length > 0 ? record(file, messages) : null;
  } catch {
    // Whatever is wrong with it, the recording must not suffer.
    return null;
  }
}

// ============================
// Out of the video
// ============================

interface Message {
  /** Seconds from the segment's first picture. */
  at: number;
  data: Record<string, unknown>;
}

function readMessages(ts: Buffer): Message[] {
  const pictures: { pts: number; head: Buffer[]; size: number }[] = [];
  let video = -1;
  for (let at = 0; at + PACKET <= ts.length; at += PACKET) {
    if (ts[at] !== 0x47) return [];
    const pid = ((ts[at + 1] & 0x1f) << 8) | ts[at + 2];
    if (video !== -1 && pid !== video) continue;
    const control = (ts[at + 3] >> 4) & 3;
    if (!(control & 1)) continue;
    const from = 4 + (control & 2 ? 1 + ts[at + 4] : 0);
    if (from >= PACKET) continue;
    let payload = ts.subarray(at + from, at + PACKET);

    if (ts[at + 1] & 0x40) {
      const isVideo = payload.length >= 14 && payload[0] === 0 && payload[1] === 0 && payload[2] === 1 && (payload[3] & 0xf0) === 0xe0;
      if (!isVideo || !(payload[7] & 0x80)) continue;
      video = pid;
      const p = payload;
      const pts = ((p[9] >> 1) & 7) * 2 ** 30 + (((p[10] << 8) | p[11]) >> 1) * 2 ** 15 + (((p[12] << 8) | p[13]) >> 1);
      payload = payload.subarray(9 + payload[8]);
      pictures.push({ pts, head: [], size: 0 });
    }
    const picture = pictures[pictures.length - 1];
    if (!picture || picture.size >= HEAD_BYTES) continue;
    picture.head.push(payload);
    picture.size += payload.length;
  }
  if (pictures.length === 0) return [];

  const base = pictures[0].pts;
  const near = (pts: number) => (pts - base > PTS_WRAP / 2 ? pts - PTS_WRAP : base - pts > PTS_WRAP / 2 ? pts + PTS_WRAP : pts);
  // With B-frames the first picture stored is not the first one shown.
  const first = pictures.reduce((min, p) => Math.min(min, near(p.pts)), Infinity);
  return pictures
    .flatMap((p) => messagesIn(Buffer.concat(p.head)).map((data) => ({ at: (near(p.pts) - first) / CLOCK, data })))
    .sort((a, b) => a.at - b.at);
}

/** The scoreboard messages before the picture's own data. */
function messagesIn(head: Buffer): Record<string, unknown>[] {
  const found: Record<string, unknown>[] = [];
  let start = nextStart(head, 0);
  while (start !== -1 && start < head.length) {
    const type = head[start] & 0x1f;
    if (type >= 1 && type <= 5) break;
    const next = nextStart(head, start);
    if (type === 6 && next !== -1) found.push(...userData(withoutEscapes(head.subarray(start + 1, next - 3))));
    start = next;
  }
  return found;
}

/** Where the next NAL unit begins, after its start code; -1 when there is none. */
function nextStart(data: Buffer, from: number): number {
  for (let i = from; i + 3 <= data.length; i++) {
    if (data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 1) return i + 3;
  }
  return -1;
}

/** H.264 puts a 3 after two zeros, so that no data looks like a start code. */
function withoutEscapes(nal: Buffer): Buffer {
  const out: number[] = [];
  let zeros = 0;
  for (const b of nal) {
    if (zeros >= 2 && b === 3) {
      zeros = 0;
      continue;
    }
    out.push(b);
    zeros = b === 0 ? zeros + 1 : 0;
  }
  return Buffer.from(out);
}

function userData(sei: Buffer): Record<string, unknown>[] {
  const found: Record<string, unknown>[] = [];
  let at = 0;
  // The last byte is the stop bit.
  while (at + 2 < sei.length) {
    const number = () => {
      let n = 0;
      while (sei[at] === 0xff) { n += 255; at++; }
      return n + (sei[at++] ?? 0);
    };
    const type = number();
    const size = number();
    const body = sei.subarray(at, at + size);
    at += size;
    if (type !== 5 || body.length !== size || size > MAX_MESSAGE || !body.subarray(0, 16).equals(SCOREBOARD_UUID)) continue;
    try {
      const data: unknown = JSON.parse(body.subarray(16).toString("utf8"));
      if (data && typeof data === "object" && (data as { v?: unknown }).v === 1) found.push(data as Record<string, unknown>);
    } catch { /* one broken message: the next one has everything again */ }
  }
  return found;
}

// ============================
// What changed, and when
// ============================

const whole = (v: unknown, min: number, max: number): v is number => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;

const round = (s: number) => Math.round(s * 1000) / 1000;

/** A score or a period with its age in seconds; undefined when the message has none that makes sense. */
function figure(v: unknown, min: number, max: number): { value: number | null; age: number } | undefined {
  if (v === null) return { value: null, age: 0 };
  if (!Array.isArray(v) || !whole(v[0], min, max) || !whole(v[1], 0, 1e9)) return undefined;
  return { value: v[0], age: v[1] / 1000 };
}

function clock(v: unknown, at: number): { value: ClockState | null; age: number } | undefined {
  if (v === null) return { value: null, age: 0 };
  if (!Array.isArray(v) || !whole(v[0], 0, 600_000) || !whole(v[1], -1, 1) || ![1, 10, 100].includes(v[2]) || !whole(v[3], 0, 1e9)) return undefined;
  return { value: [v[0], v[1] as -1 | 0 | 1, v[2], round(at - v[3] / 1000)], age: v[3] / 1000 };
}

/** Whether the player, counting from `a`, shows something else than `b` says. */
function clockDiffers(a: ClockState | null, b: ClockState | null): boolean {
  if (!a || !b) return a !== b;
  if (a[1] !== b[1] || (a[2] === 100) !== (b[2] === 100)) return true;
  if (a[1] === 0) return a[0] !== b[0];
  return Math.abs(a[0] + a[1] * (b[3] - a[3]) * 100 - b[0]) > CLOCK_TOLERANCE;
}

function record(file: string, messages: Message[]): SegmentScoreboard | null {
  const changes: ScoreboardChange[] = [];
  const matchAnchors: NonNullable<SegmentScoreboard["matchAnchors"]> = [];
  const known: { own?: number | null; opponent?: number | null; period?: number | null; clock?: ClockState | null; synced?: boolean } = {};
  let last: number | null = null;

  for (const { at, data } of messages) {
    const when = (age: number) => round(Math.max(at - age, -MAX_AGE_S));
    const away = data.f === 1;
    const figures = [
      ["own", figure(away ? data.b : data.h, 0, 999)],
      ["opponent", figure(away ? data.h : data.b, 0, 999)],
      ["period", figure(data.p, 1, 99)],
    ] as const;
    const time = clock(data.k, at);
    const synced = data.s === 1;
    if (Object.hasOwn(data, "m")) matchAnchors.push([round(at), synced && whole(data.m, 0, Number.MAX_SAFE_INTEGER) ? data.m : null]);
    if (!time && figures.every(([, f]) => !f) && !Object.hasOwn(data, "m")) continue;
    last = round(at);
    if (synced !== known.synced) changes.push([when(known.synced === undefined ? MAX_AGE_S : 0), "synced", (known.synced = synced)]);
    for (const [name, f] of figures) {
      if (!f || f.value === known[name]) continue;
      known[name] = f.value;
      changes.push([when(f.age), name, f.value]);
    }
    if (time && (known.clock === undefined || clockDiffers(known.clock, time.value))) {
      known.clock = time.value;
      changes.push([when(time.age), "clock", time.value]);
    }
  }
  return last === null ? null : { file, last, changes, ...(matchAnchors.length > 0 && { matchAnchors }) };
}

// ============================
// Kept next to the recording
// ============================

/** What the collector and the routes need of storage. */
export interface ScoreboardStorage {
  readFileIfExists(key: string): Promise<string | null>;
  uploadBuffer(key: string, body: string, contentType: string): Promise<unknown>;
}

/** Under the recording's own folder, so it is deleted with the recording. */
export function scoreboardKey(recording: string, part: number): string {
  return `${recording}/p${part}.scoreboard.json`;
}

/** A stored part's records, in order. Empty when it had no scoreboard, or the file is broken. */
export async function readScoreboard(storage: Pick<ScoreboardStorage, "readFileIfExists">, recording: string, part: number): Promise<SegmentScoreboard[]> {
  const raw = await storage.readFileIfExists(scoreboardKey(recording, part));
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? (parsed as SegmentScoreboard[]).filter((r) => r && typeof r.file === "string" && Number.isFinite(r.last) && Array.isArray(r.changes))
      : [];
  } catch {
    return [];
  }
}

/** Written at most this often while filming: a crash loses no more of it. */
const SAVE_EVERY_MS = 10_000;

/** One part's records while it is being filmed. Nothing is stored for a match without a scoreboard. */
export class PartScoreboard {
  private records: SegmentScoreboard[] = [];
  private unsaved = false;
  private savedAt = 0;
  private restored: boolean;
  private writes: Promise<unknown> = Promise.resolve();

  constructor(
    private storage: ScoreboardStorage,
    private recording: string,
    private part: number,
    /** The part was already on when the server started: what is stored comes first. */
    recovered: boolean,
  ) {
    this.restored = !recovered;
  }

  add(ts: Buffer, file: string): void {
    const found = scoreboardOf(ts, file);
    if (!found) return;
    this.records.push(found);
    this.unsaved = true;
  }

  list(): SegmentScoreboard[] {
    return this.records;
  }

  /** Returns the filename only after the card is durable. */
  markLatestCard(secondsToLiveEdge: ReadonlyMap<string, number>): Promise<string | undefined> {
    return this.exclusive(async () => {
      await this.restore();
      const record = this.records.slice().reverse().find(({ changes, file, last }) =>
        (secondsToLiveEdge.get(file) ?? Infinity) - last <= SILENT_AFTER_S &&
        changes.some(([, field, value]) => field === "own" && typeof value === "number") &&
        changes.some(([, field, value]) => field === "opponent" && typeof value === "number"),
      );
      if (!record || record.card) return record?.file;
      await this.write(record);
      record.card = true;
      return record.file;
    });
  }

  /** Throws when storage does. What is in memory is kept, and written the next time. */
  save({ now = false } = {}): Promise<void> {
    return this.exclusive(async () => {
      await this.restore();
      if (!this.unsaved || (!now && Date.now() - this.savedAt < SAVE_EVERY_MS)) return;
      await this.write();
    });
  }

  private async restore(): Promise<void> {
    if (this.restored) return;
    const before = await readScoreboard(this.storage, this.recording, this.part);
    const have = new Set(this.records.map((r) => r.file));
    this.records.unshift(...before.filter((r) => !have.has(r.file)));
    this.restored = true;
  }

  private exclusive<T>(run: () => Promise<T>): Promise<T> {
    const next = this.writes.then(run);
    this.writes = next.catch(() => {});
    return next;
  }

  private async write(card?: SegmentScoreboard): Promise<void> {
    this.unsaved = false;
    try {
      const records = card ? this.records.map((r) => r === card ? { ...r, card: true } : r) : this.records;
      await this.storage.uploadBuffer(scoreboardKey(this.recording, this.part), JSON.stringify(records), "application/json");
      this.savedAt = Date.now();
    } catch (err) {
      this.unsaved = true;
      throw err;
    }
  }
}
