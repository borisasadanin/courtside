/**
 * Putting a match together from the phone's recording and what was broadcast
 * (#290–#292). Pure: no storage, no clock, so every rule here can be tested.
 *
 * ## One clock
 *
 * Every moment is turned into the server's clock, in milliseconds. The phone's
 * times are moved by the difference its manifest showed (`sentAt`). A broadcast
 * segment says only when it was *saved*, some seconds after it was filmed, and
 * saving is uneven; placeBroadcast() works out when it was filmed.
 *
 * ## One film out of several recordings
 *
 * A match filmed with an interrupted broadcast can have several recordings
 * (`VodEntry.continues`), while the phone has one. The phone's picture is
 * divided among them by time: each recording takes over at the moment its own
 * broadcast began. Every recording keeps its own folder and playlist, with its
 * part of the new picture in it. So:
 *
 *   - the film is still its recordings' playlists played in order, with
 *     nothing twice, and whoever joins them need not know about the swap;
 *   - a clip's segments are still in its own recording's folder, where a shared
 *     link is allowed to fetch them, and the replay still finds its marker;
 *   - each recording is swapped by writing one file. In between two of them the
 *     film is the new first part and the old second part: whole, and in order.
 */
import { RESUME_ALLOWANCE_MS } from "./gaps.js";
import { feedOf } from "./playlist-rewrite.js";
import type { RecordedPause, RecordingGap } from "./types.js";

// --- The replay as it is ---

export interface PlaylistEntry {
  file: string;
  duration: number;
  discontinuity: boolean;
}

/** The segments of a stored playlist, in order. */
export function readPlaylist(manifest: string): PlaylistEntry[] {
  const out: PlaylistEntry[] = [];
  let duration = 0;
  let discontinuity = false;
  for (const raw of manifest.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("#EXTINF:")) duration = parseFloat(line.slice(8)) || 2;
    else if (line === "#EXT-X-DISCONTINUITY") discontinuity = true;
    else if (line && !line.startsWith("#")) {
      const file = line.split("?")[0].split("/").pop();
      if (file) out.push({ file, duration, discontinuity });
      discontinuity = false;
    }
  }
  return out;
}

/** Which pause a marker segment stands for, or null for an ordinary segment. */
export function pauseNumber(file: string): number | null {
  const m = file.match(/^pause(\d+)_/);
  return m ? Number(m[1]) : null;
}

/** A recording as it is stored, as far as the film is concerned. */
export interface StoredRecording {
  id: string;
  createdAt: number;
  playlist: PlaylistEntry[];
  /** When segments were saved (ms), by file name: from the collector's checkpoints. */
  savedAt: Map<string, number>;
  /** When segments were filmed (ms), by file name: known after an earlier swap. */
  filmedAt: Map<string, number>;
  pauses: RecordedPause[];
}

/** A segment of the replay as it is, and when it was filmed. */
export interface PlacedSegment {
  file: string;
  recording: string;
  /** Filmed at, ms. */
  start: number;
  /** Seconds. */
  duration: number;
  /** Goes on from the one before it without a jump. */
  joins: boolean;
}

/** From filmed to saved, when nothing tells: one segment, and half a polling round. */
const DEFAULT_DELAY_MS = 2_000;
const MIN_DELAY_MS = 500;
/**
 * The longest believed. Restreamer looks for a returning camera only every
 * fifth second, so the time from "live" on the phone to the first segment is
 * the delay plus anything up to that.
 */
const MAX_DELAY_MS = 4_000;
/** A segment this much later than the ones before it explain means picture was lost in between. */
const LOST_MS = 1_500;

/**
 * When each broadcast segment was filmed.
 *
 * Within one run of the feed the segments' own lengths say how far apart they
 * are. When they were saved says where the run lies: none is saved before it
 * was filmed, and the promptest ones show the delay without the polling's
 * unevenness, so it is the smallest lateness that counts. If that rises for
 * good within a run, picture was lost there.
 *
 * What remains is the delay itself, the same for the whole match: the shortest
 * time from the phone's "live" to the run that followed.
 */
export function placeBroadcast(
  recordings: StoredRecording[],
  live: { streamId: string; at: number }[],
): Map<string, PlacedSegment[]> {
  interface Run { recording: StoredRecording; segments: { entry: PlaylistEntry; joins: boolean; at: number | null }[]; base: number | null }
  const runs: Run[] = [];

  for (const recording of recordings) {
    let feed: string | null = null;
    let run: Run | null = null;
    for (const entry of recording.playlist) {
      if (pauseNumber(entry.file) !== null) {
        run = null;
        continue;
      }
      const f = feedOf(entry.file);
      if (!run || f !== feed || entry.discontinuity) {
        run = { recording, segments: [], base: null };
        runs.push(run);
      }
      feed = f;
      run.segments.push({ entry, joins: run.segments.length > 0, at: null });
    }
  }

  for (const run of runs) {
    // How late each segment was saved, counted from the run's beginning.
    let end = 0;
    const lateness = run.segments.map(({ entry }) => {
      end += entry.duration * 1000;
      const saved = run.recording.savedAt.get(entry.file);
      return saved === undefined ? Infinity : saved - end;
    });
    const promptest = [...lateness];
    for (let i = promptest.length - 2; i >= 0; i--) promptest[i] = Math.min(promptest[i], promptest[i + 1]);
    if (!Number.isFinite(promptest[0])) continue;

    let lag = promptest[0];
    run.base = lag;
    let start = 0;
    run.segments.forEach((s, i) => {
      const rise = promptest[i] - lag;
      // The last few have nothing after them to show that they were merely late.
      if (Number.isFinite(rise) && (rise > 5_000 || (rise > LOST_MS && run.segments.length - i >= 5))) {
        lag = promptest[i];
        s.joins = false;
      }
      s.at = start + lag;
      start += s.entry.duration * 1000;
    });
  }

  const delay = broadcastDelay(runs.flatMap((r) => (r.base === null ? [] : [{ streamId: r.recording.id, base: r.base }])), live);

  const out = new Map<string, PlacedSegment[]>(recordings.map((r) => [r.id, []]));
  for (const run of runs) {
    const placed = out.get(run.recording.id)!;
    for (const { entry, joins, at } of run.segments) {
      const before = placed.at(-1);
      const following = before ? before.start + before.duration * 1000 : run.recording.createdAt + DEFAULT_DELAY_MS;
      const known = run.recording.filmedAt.get(entry.file);
      // Never before the one it follows: the order is certain, the moments are not.
      const start = known ?? Math.max(at === null ? following : at - delay, before ? before.start + 1 : -Infinity);
      placed.push({ file: entry.file, recording: run.recording.id, start, duration: entry.duration, joins });
    }
  }
  return out;
}

function broadcastDelay(runs: { streamId: string; base: number }[], live: { streamId: string; at: number }[]): number {
  let shortest = Infinity;
  for (const run of runs) {
    const before = live.filter((e) => e.streamId === run.streamId && e.at <= run.base);
    if (before.length === 0) continue;
    shortest = Math.min(shortest, run.base - Math.max(...before.map((e) => e.at)));
  }
  // Far longer than any delay: the "live" belonged to something else.
  if (shortest > 20_000) return DEFAULT_DELAY_MS;
  return Math.min(MAX_DELAY_MS, Math.max(MIN_DELAY_MS, shortest));
}

// --- Dividing the film among its recordings ---

/** From when each recording of the film has it, in order. The first has everything before too. */
export type Layout = { recording: string; from: number }[];

/**
 * `known` is how the film was divided before, when some of the work was done. A
 * recording in it keeps its place; one filmed since gets its own (a match can
 * be stopped, its highlights made, and then filmed on).
 */
export function layoutOf(recordings: { id: string; createdAt: number }[], placed: Map<string, PlacedSegment[]>, known: Layout = []): Layout {
  let previous = -Infinity;
  return recordings.map((r, i) => {
    const before = known.find((l) => l.recording === r.id)?.from;
    const begins = before || (placed.get(r.id)?.[0]?.start ?? r.createdAt);
    const from = i === 0 ? 0 : Math.max(previous + 1, begins);
    previous = from;
    return { recording: r.id, from };
  });
}

export function recordingAt(layout: Layout, at: number): string {
  let found = layout[0].recording;
  for (const l of layout) if (at >= l.from) found = l.recording;
  return found;
}

// --- The new film ---

/** A repackaged segment of the phone's recording, on the server's clock. */
export interface PhoneSegment {
  file: string;
  /** The recording whose folder it is in. */
  recording: string;
  part: number;
  start: number;
  duration: number;
}

export interface PhonePause {
  type: "period" | "timeout";
  /** The moment as the phone wrote it, which is also what it told the platform. */
  said?: number;
  at: number;
  resumedAt?: number;
}

export interface FilmItem {
  file: string;
  recording: string;
  start: number;
  duration: number;
  from: "phone" | "broadcast" | "pause";
  joins: boolean;
}

export interface FilmPause extends RecordedPause {
  recording: string;
  /** Its marker segment is not in storage yet. */
  isNew: boolean;
}

export interface Film {
  items: FilmItem[];
  pauses: FilmPause[];
}

/** Two pauses noted this close together are the same one, seen by the phone and by the platform. */
const SAME_PAUSE_MS = 30_000;
/** A part that ended with a pause ends about when the button was pressed. */
const PAUSE_SLACK_MS = 10_000;
/** A seam this short between two of the phone's segments is none. */
const SEAM_MS = 200;
/** A hole shorter than this is not worth a jump to the broadcast and back. */
const MIN_HOLE_MS = 1_000;
/** Missing picture is marked from this length (#263). */
export const MIN_GAP_MS = 5_000;
const PAUSE_SECONDS = 4;

export const pauseFile = (n: number): string => `pause${n}_seg_00000.ts`;

/**
 * The phone's picture wherever it has any, the broadcast's in the holes, and
 * the pauses between. A broadcast segment is used when its middle is in a
 * hole, so at an edge at most half a segment is seen twice or lost, on top of
 * what the two clocks disagree by.
 */
export function assembleFilm(
  recordings: StoredRecording[],
  placed: Map<string, PlacedSegment[]>,
  layout: Layout,
  phone: PhoneSegment[],
  phonePauses: PhonePause[],
): Film {
  const sorted = [...phone].sort((a, b) => a.start - b.start);
  const covered = coverage(sorted);
  const limit = (recording: string): [number, number] => {
    const i = layout.findIndex((l) => l.recording === recording);
    return [i <= 0 ? -Infinity : layout[i].from, layout[i + 1]?.from ?? Infinity];
  };

  // The pauses the platform knows of, where their markers are in the replay.
  interface Known { recording: string; n: number; recorded?: RecordedPause; at?: number; resumedAt?: number; phone?: PhonePause; index: number }
  const known: Known[] = [];
  for (const r of recordings) {
    const segments = placed.get(r.id) ?? [];
    let index = 0;
    const marked = new Set<number>();
    for (const entry of r.playlist) {
      const n = pauseNumber(entry.file);
      if (n === null) {
        index++;
        continue;
      }
      if (marked.has(n)) continue;
      marked.add(n);
      const before = segments[index - 1];
      const after = segments[index];
      const recorded = r.pauses.find((p) => p.n === n);
      // When the buttons were pressed, not where the broadcast's picture ends and
      // begins: it may have been gone for minutes on either side (#263). Only
      // recordings from before that was noted have nothing but the picture to go
      // by. Never inside the picture on either side: the order is certain.
      const ended = before && before.start + before.duration * 1000;
      const at = Math.min(Math.max(moment(recorded?.at) ?? ended ?? after?.start ?? NaN, ended ?? -Infinity), after?.start ?? Infinity);
      const resumedAt = Math.min(Math.max(moment(recorded?.resumedAt) ?? after?.start ?? NaN, at), after?.start ?? Infinity);
      known.push({
        recording: r.id, n, index, recorded,
        ...(Number.isFinite(at) && { at }),
        ...(Number.isFinite(resumedAt) && { resumedAt }),
      });
    }
    for (const p of r.pauses) {
      if (marked.has(p.n)) continue;
      const at = moment(p.at);
      const resumedAt = moment(p.resumedAt);
      known.push({ recording: r.id, n: p.n, index: segments.length, recorded: p, ...(at && { at }), ...(resumedAt && { resumedAt }) });
    }
  }

  // The same press, seen from both sides. The phone told the platform the moment
  // it wrote down itself, so that is compared too: it holds whatever the clocks
  // say, and however much picture was gone around the pause. The nearest pair first.
  const apart = (k: Known, p: PhonePause): number => {
    const told = moment(k.recorded?.at);
    return Math.min(...[
      k.at !== undefined ? k.at - p.at : NaN,
      told !== undefined ? told - p.at : NaN,
      told !== undefined && p.said !== undefined ? told - p.said : NaN,
    ].filter((d) => !Number.isNaN(d)).map(Math.abs));
  };
  const pairs = phonePauses
    .flatMap((p) => known.map((k) => ({ k, p, apart: apart(k, p) })))
    .filter((x) => x.apart <= SAME_PAUSE_MS)
    .sort((a, b) => a.apart - b.apart);
  const matched = new Set<PhonePause>();
  for (const { k, p } of pairs) {
    if (k.phone || matched.has(p)) continue;
    k.phone = p;
    matched.add(p);
  }
  const unmatched = phonePauses.filter((p) => !matched.has(p));

  interface Marker { recording: string; n: number; type: "period" | "timeout"; at: number; resumedAt?: number; isNew: boolean; index?: number }
  const settle = (p: PhonePause): { at: number; resumedAt?: number } => {
    // The part goes on for a moment after the button is pressed: that is before the pause.
    const through = covered.find((c) => c.start < p.at && c.end > p.at && c.end - p.at <= PAUSE_SLACK_MS);
    const at = through ? through.end : p.at;
    const next = covered.find((c) => c.start >= at)?.start;
    const resumedAt = p.resumedAt === undefined ? next : next === undefined ? p.resumedAt : Math.min(p.resumedAt, next);
    return { at, ...(resumedAt !== undefined && { resumedAt: Math.max(resumedAt, at) }) };
  };
  const inside = (recording: string, at: number) => {
    const [from, to] = limit(recording);
    return Math.min(Math.max(at, from), to - 1);
  };
  const markers: Marker[] = [];
  for (const k of known) {
    if (k.at === undefined && !k.phone) continue;
    const when = k.phone ? settle(k.phone) : { at: k.at!, ...(k.resumedAt !== undefined && { resumedAt: k.resumedAt }) };
    markers.push({
      recording: k.recording, n: k.n, type: k.recorded?.type ?? k.phone?.type ?? "period",
      ...when, at: inside(k.recording, when.at), isNew: false, index: k.index,
    });
  }
  const taken = new Map<string, number>(recordings.map((r) => [
    r.id,
    Math.max(0, ...r.pauses.map((p) => p.n), ...r.playlist.map((e) => pauseNumber(e.file) ?? broadcastPart(e.file))),
  ]));
  for (const p of unmatched) {
    const when = settle(p);
    const recording = recordingAt(layout, when.at);
    const n = taken.get(recording)! + 1;
    taken.set(recording, n);
    markers.push({ recording, n, type: p.type, ...when, isNew: true });
  }

  // Everything gets one moment to be sorted by. A broadcast segment is kept on
  // its own side of its recording's pauses and within its recording, whatever
  // the estimate of when it was filmed says.
  const found: { key: number; order: number; item: FilmItem; part?: number; index?: number }[] = [];
  let order = 0;
  for (const r of recordings) {
    const own = markers.filter((m) => m.recording === r.id && m.index !== undefined);
    const [from, to] = limit(r.id);
    (placed.get(r.id) ?? []).forEach((s, i) => {
      const after = Math.max(from, ...own.filter((m) => m.index! <= i).map((m) => m.resumedAt ?? m.at));
      const before = Math.min(to, ...own.filter((m) => m.index! > i).map((m) => m.at));
      const middle = s.start + s.duration * 500;
      const key = Math.max(after + 1, Math.min(before - 1, middle));
      if (covered.some((c) => key >= c.start && key < c.end)) return;
      if (markers.some((m) => m.isNew && key >= m.at && key < (m.resumedAt ?? m.at))) return;
      found.push({ key, order: order++, index: i, item: { file: s.file, recording: r.id, start: s.start, duration: s.duration, from: "broadcast", joins: s.joins } });
    });
  }
  for (const s of sorted) {
    found.push({ key: s.start + s.duration * 500, order: order++, part: s.part, item: { file: s.file, recording: s.recording, start: s.start, duration: s.duration, from: "phone", joins: true } });
  }
  for (const m of markers) {
    found.push({ key: m.at, order: order++, item: { file: pauseFile(m.n), recording: m.recording, start: m.at, duration: PAUSE_SECONDS, from: "pause", joins: false } });
  }
  found.sort((a, b) => a.key - b.key || a.order - b.order);

  // A pause is something between two pieces of play.
  while (found.at(-1)?.item.from === "pause") found.pop();
  while (found[0]?.item.from === "pause") found.shift();

  found.forEach((f, i) => {
    const before = found[i - 1];
    if (!before || before.item.from !== f.item.from || f.item.from === "pause") {
      f.item.joins = false;
    } else if (f.item.from === "phone") {
      const seam = f.item.start - (before.item.start + before.item.duration * 1000);
      f.item.joins = before.part === f.part && Math.abs(seam) < SEAM_MS;
      if (f.item.joins) before.item.duration = (f.item.start - before.item.start) / 1000;
    } else {
      f.item.joins = f.item.joins && before.item.recording === f.item.recording && before.index === f.index! - 1;
    }
  });

  // The film goes on after every pause that is left in it, also in the next
  // recording. films.ts takes a pause without an end as one to put a card after.
  found.forEach((f, i) => {
    const marker = f.item.from === "pause" && markers.find((m) => m.recording === f.item.recording && pauseFile(m.n) === f.item.file);
    if (marker) marker.resumedAt ??= Math.max(marker.at, found.slice(i + 1).find((x) => x.item.from !== "pause")!.item.start);
  });

  return {
    items: found.map((f) => f.item),
    pauses: markers
      .sort((a, b) => a.at - b.at)
      .map((m) => ({
        recording: m.recording, n: m.n, type: m.type, isNew: m.isNew,
        at: iso(m.at),
        ...(m.resumedAt !== undefined && { resumedAt: iso(m.resumedAt) }),
      })),
  };
}

/** The recording part a broadcast segment is from, which is also its pause's number. */
function broadcastPart(file: string): number {
  const n = Number(file.match(/^p(\d+)_/)?.[1] ?? 0);
  return n < PHONE_PART ? n : 0;
}

/** The phone's parts are numbered from here in file names, far above any broadcast's. */
export const PHONE_PART = 1_000;

/** Whether a segment is from a phone's recording, by its name. */
export function isPhoneSegment(file: string): boolean {
  return Number(file.match(/^p(\d+)_/)?.[1] ?? 0) >= PHONE_PART;
}

function coverage(sorted: PhoneSegment[]): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  for (const s of sorted) {
    const end = s.start + s.duration * 1000;
    const last = out.at(-1);
    if (last && s.start - last.end < MIN_HOLE_MS) last.end = Math.max(last.end, end);
    else out.push({ start: s.start, end });
  }
  return out;
}

const iso = (ms: number) => new Date(ms).toISOString();

function moment(written: string | undefined): number | undefined {
  const ms = Date.parse(written ?? "");
  return Number.isNaN(ms) ? undefined : ms;
}

/**
 * What a broadcast is normally without at a pause: the last moment before it was
 * pressed, which was never saved, and the first after, while the camera connects
 * (gaps.ts).
 */
const BEFORE_PAUSE_MS = MAX_DELAY_MS;
const AFTER_PAUSE_MS = RESUME_ALLOWANCE_MS;

/** Where the film has no picture from either source, by recording. Pauses are not missing picture. */
export function gapsOf(film: Film): Map<string, RecordingGap[]> {
  const out = new Map<string, RecordingGap[]>();
  const resumed = new Map(film.pauses.map((p) => [`${p.recording}/${pauseFile(p.n)}`, p.resumedAt ? Date.parse(p.resumedAt) : undefined]));
  let until: number | undefined;
  let before: FilmItem | undefined;
  for (const item of film.items) {
    const normal = item.from === "pause" ? (before?.from === "broadcast" ? BEFORE_PAUSE_MS : 0)
      : before?.from === "pause" && item.from === "broadcast" ? AFTER_PAUSE_MS : 0;
    if (until !== undefined && item.start - until - normal >= MIN_GAP_MS) {
      const gaps = out.get(item.recording) ?? [];
      gaps.push({ before: item.file, seconds: Math.round((item.start - until) / 1000), startedAt: iso(until) });
      out.set(item.recording, gaps);
    }
    if (item.from === "pause") until = resumed.get(`${item.recording}/${item.file}`);
    else until = Math.max(until ?? -Infinity, item.start + item.duration * 1000);
    before = item;
  }
  return out;
}

/**
 * A recording's share of the film, as the playlist that is stored. The time
 * each segment was filmed is in it, as in a broadcast's: the website finds a
 * highlight by that when it does not find its segment, as for a viewer whose
 * list of highlights is from before the swap.
 */
export function playlistOf(items: FilmItem[]): string {
  const lines = [
    "#EXTM3U",
    "#EXT-X-VERSION:3",
    "#EXT-X-PLAYLIST-TYPE:VOD",
    `#EXT-X-TARGETDURATION:${Math.max(4, ...items.map((i) => Math.ceil(i.duration)))}`,
    "#EXT-X-MEDIA-SEQUENCE:0",
  ];
  items.forEach((item, i) => {
    if (i > 0 && !item.joins) lines.push("#EXT-X-DISCONTINUITY");
    if (item.from !== "pause") lines.push(`#EXT-X-PROGRAM-DATE-TIME:${iso(item.start)}`);
    lines.push(`#EXTINF:${item.duration.toFixed(6)},`, item.file);
  });
  lines.push("#EXT-X-ENDLIST");
  return lines.join("\n") + "\n";
}

export function secondsOf(items: { duration: number }[]): number {
  return items.reduce((sum, i) => sum + i.duration, 0);
}

// --- Highlights ---

/** As during a broadcast (clip-service.ts): about 8 s, ending a little after the press. */
const CLIP_SECONDS = 8;
const AFTER_PRESS_MS = 2_000;
/** A star pressed in the pause is about what was just filmed. */
const PRESSED_IN_PAUSE_MS = 30_000;

/** The segments of a highlight pressed at `at`, or null when there is no picture of it. */
export function clipWindow(items: FilmItem[], at: number): FilmItem[] | null {
  const endOf = (i: FilmItem) => i.start + i.duration * 1000;
  let last = items.findIndex((i) => i.from !== "pause" && i.start <= at + SEAM_MS && endOf(i) > at - SEAM_MS);
  if (last === -1) {
    let pause = items.length - 1;
    while (pause >= 0 && items[pause].start > at) pause--;
    if (pause < 1 || items[pause].from !== "pause" || items[pause - 1].from === "pause") return null;
    if (at - endOf(items[pause - 1]) > PRESSED_IN_PAUSE_MS) return null;
    last = pause - 1;
  }
  // Whether the picture goes on from one item to the next, also across a change of source.
  const goesOn = (i: number) =>
    i > 0 && i < items.length && items[i].from !== "pause" && items[i - 1].from !== "pause" &&
    items[i].start - endOf(items[i - 1]) < LOST_MS;

  while (endOf(items[last]) < at + AFTER_PRESS_MS && goesOn(last + 1)) last++;
  let first = last;
  const length = () => secondsOf(items.slice(first, last + 1));
  while (length() < CLIP_SECONDS - 0.05 && goesOn(first)) first--;
  // Just after tip-off there is little before the press: take more after it.
  while (length() < CLIP_SECONDS - 0.05 && goesOn(last + 1)) last++;
  return length() < 1 ? null : items.slice(first, last + 1);
}

// --- Checking ---

/** An edge where the sources meet can be off by half a broadcast segment each way. */
const EDGE_SECONDS = 2.5;

/**
 * Seconds of these stretches that the film has no picture of, from either
 * source. For pieces that could not be used: the phone has the only copy of what
 * is counted here.
 */
export function uncoveredSeconds(film: Film, stretches: { start: number; duration: number }[]): number {
  const content = film.items.filter((i) => i.from !== "pause");
  return stretches.reduce((sum, s) => {
    const end = s.start + s.duration * 1000;
    const seen = content.reduce((ms, i) => ms + Math.max(0, Math.min(end, i.start + i.duration * 1000) - Math.max(s.start, i.start)), 0) / 1000;
    const lost = s.duration - seen;
    return lost > Math.min(EDGE_SECONDS, s.duration / 2) ? sum + lost : sum;
  }, 0);
}

/**
 * Why the new film must not replace the old one, in words for the admin, or
 * null when it may (#292).
 */
export function problemWith(film: Film, facts: {
  /** Seconds of picture in the replay as it is, pauses left out. */
  oldSeconds: number;
  oldHasSound: boolean;
  /** Seconds the phone said it recorded, and how much of that came out with picture and with sound. */
  promised: number;
  usable: number;
  withSound: number;
}): string | null {
  const content = film.items.filter((i) => i.from !== "pause");
  if (content.length === 0) return "Inspelningen innehåller ingen film.";
  const seconds = secondsOf(content);
  // With much of it unusable the old one is kept, unless the new one shows more of the match.
  if (facts.usable < facts.promised * 0.9 - 2 && seconds < facts.oldSeconds + MIN_GAP_MS / 1000) {
    return `Bara ${clock(facts.usable)} av ${clock(facts.promised)} i inspelningen gick att använda.`;
  }
  const phone = secondsOf(content.filter((i) => i.from === "phone"));
  if (Math.abs(phone - facts.usable) > 2 + facts.usable * 0.01) {
    return "Inspelningens bitar stämmer inte med deras tider.";
  }
  if (seconds < facts.oldSeconds - Math.max(10, facts.oldSeconds * 0.02)) {
    return `Den nya reprisen blev kortare än den gamla (${clock(seconds)} mot ${clock(facts.oldSeconds)}).`;
  }
  // No sound at all is a camera without a microphone, if the broadcast had none either.
  const silent = facts.usable - facts.withSound;
  if (silent > 2 + facts.usable * 0.02 && (facts.oldHasSound || facts.withSound > 0)) return "Ljudet saknas i delar av inspelningen.";
  return null;
}

export function clock(seconds: number): string {
  const s = Math.round(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
