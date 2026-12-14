/**
 * Making a phone's uploaded recording into a replay and highlights
 * (#289–#292, #298).
 *
 * One run of processRecording() does what is left to do for one recording and
 * may be cut off anywhere: by a restart, by storage failing, by the admin
 * deleting the match. Every step is safe to repeat, and what took time is
 * written down under uploads/<recordingId>/state/:
 *
 *   manifest.json  what the phone said it has
 *   work.json      which pieces are repackaged, into which segments, and which
 *                  highlights are made
 *   plan.json      the new replay, once it has been checked. From then on the
 *                  run only carries the plan out.
 *
 * The order is: repackage every piece into new segments beside the old ones
 * (nobody sees them), put the film together, check it, then swap each
 * recording's playlist by writing its index.m3u8. The old segments stay for
 * seven days, so a viewer in the middle of the old replay goes on watching,
 * and so do clips that could not be remade. If the check fails nothing has
 * been changed.
 *
 * How a film of several recordings is divided is told in recording-timeline.ts.
 */
import crypto from "node:crypto";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyBaseLogger } from "fastify";
import { config } from "./config.js";
import { clubManifest, defaultAwayTeam, defaultHomeTeam } from "./club-config.js";
import type { DeletedMarks } from "./deleted-marks.js";
import { CHAIN_WINDOW_MS, filmKey, finished, groupFilms } from "./films.js";
import { deleteAfter, guestMp4Key, guestThumbnailKey, GUEST_RETENTION_MS, type GuestClip, type GuestSpace, type GuestSpaces } from "./guest-spaces.js";
import { MIN_PRESS_INTERVAL_MS, pressLock } from "./late-clips.js";
import { coverKey, pickCoverSegment } from "./match-images.js";
import type { MatchSchedule, MatchSummary } from "./matches.js";
import type { MinioClient } from "./minio.js";
import { convertSegmentsToMp4, extractSegmentFrame, extractThumbnail } from "./mp4-converter.js";
import { uploadPauseSegments } from "./pause-segments.js";
import type { PendingClips } from "./pending-clips.js";
import { filesOf, initName, pieceName, placeOf, type ClipEvent, type Manifest, type ManifestPart, type ManifestPiece } from "./recording-manifest.js";
import { BadPiece, repackPiece, type RepackedSegment } from "./recording-repack.js";
import { measure } from "./recording-ts.js";
import {
  assembleFilm, clipWindow, gapsOf, layoutOf, pauseNumber, PHONE_PART, placeBroadcast, playlistOf, problemWith,
  readPlaylist, recordingAt, secondsOf,
  type Film, type FilmItem, type Layout, type PhonePause, type PhoneSegment, type PlacedSegment, type StoredRecording,
} from "./recording-timeline.js";
import type { StreamMeta } from "./state.js";
import type { HighlightClip, MatchResult, RecordedPause, RecordingGap, VodEntry } from "./types.js";

export type RecordingStorage = Pick<MinioClient,
  | "readFileIfExists" | "uploadBuffer" | "downloadBuffer" | "downloadToFile" | "objectSize" | "listSizes" | "deleteKeys" | "deletePrefix"
  | "presignPut" | "readVodIndex" | "addVodEntry" | "updateVodEntry" | "readClipsIndex" | "addClipEntry" | "updateClipEntry"
  | "vodPlaylistKey" | "clipManifestKey" | "clipMp4Key" | "clipThumbnailKey">;

export type Log = Pick<FastifyBaseLogger, "info" | "warn" | "error">;

/** What the processing uses of the rest of the platform. */
export interface RecordingServices {
  storage: RecordingStorage;
  pendingClips: PendingClips;
  deletedMarks: DeletedMarks;
  guestSpaces: GuestSpaces;
  matches: Pick<MatchSchedule, "summary" | "forRecording">;
  /** Streams in memory: those still on, and those just stopped. */
  streams: Map<string, StreamMeta>;
  /** The clips of streams in memory, which the live page lists. */
  liveClips: Map<string, HighlightClip[]>;
  log: Log;
  now: () => number;
  repack?: typeof repackPiece;
}

/** What the processing needs to know of the recording besides its manifest. */
export interface JobInfo {
  recordingId: string;
  /** The paired camera's id, or "app:…". */
  cameraId?: string;
  streamIds: string[];
  /** The recording a match that was never broadcast gets. */
  streamId: string;
  /** Server clock minus phone clock, ms. */
  skewMs: number;
}

/** The check said no, or the recording cannot be used. The message is for the admin, in Swedish. */
export class RecordingFailed extends Error {}
/** The match has been deleted: stop, and leave nothing behind. */
export class MatchGone extends Error {}
/** A file that was there is not any more, or has another size: the phone must send it again. */
export class NotUploaded extends Error {}
/** The broadcast is not finished being put together. Try again in a while. */
export class NotYet extends Error {}

/** Every recording of the films that `ids` are part of, in the order they were filmed. */
export function filmsWith(entries: VodEntry[], ids: string[]): VodEntry[] {
  return groupFilms(entries)
    .filter((film) => film.some((e) => ids.includes(e.id)))
    .flat()
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export const uploadPrefix = (recordingId: string): string => `uploads/${recordingId}/`;
export const manifestKey = (recordingId: string): string => `${uploadPrefix(recordingId)}state/manifest.json`;
const workKey = (recordingId: string) => `${uploadPrefix(recordingId)}state/work.json`;
const planKey = (recordingId: string) => `${uploadPrefix(recordingId)}state/plan.json`;
/** When each segment of a swapped replay was filmed, for the next local recording of the same film. */
const filmedKey = (streamId: string) => `${streamId}/filmed.json`;
const short = (recordingId: string) => recordingId.slice(0, 8);
const backupKey = (streamId: string, recordingId: string) => `${streamId}/index.before-${short(recordingId)}.m3u8`;

/** A repackaged segment, as work.json keeps it. */
interface DoneSegment {
  file: string;
  recording: string;
  /** Seconds into the part. */
  start: number;
  duration: number;
  bytes: number;
  sound: number;
}

interface Work {
  layout?: Layout;
  /** By the piece's file name. `bytes` tells a piece that was filmed or sent anew. */
  pieces: Record<string, { bytes: number; bad?: string; segments: DoneSegment[] }>;
  /** What each highlight was last made from, so it is not made twice. */
  clips: Record<string, string>;
  /** The id the opponent's space gets, when the first clip in it is made here. */
  guestSpace?: string;
}

interface Plan {
  film: Film;
  recordings: {
    id: string;
    /** The playlist as it was. Null for a match that was never broadcast. */
    before: string | null;
    after: string;
    durationSeconds: number;
    pauses: RecordedPause[];
    gaps: RecordingGap[];
    newPauses: number[];
  }[];
}

async function readJson<T>(storage: RecordingStorage, key: string): Promise<T | null> {
  const raw = await storage.readFileIfExists(key);
  return raw === null ? null : (JSON.parse(raw) as T);
}

function writeJson(storage: RecordingStorage, key: string, value: unknown): Promise<void> {
  return storage.uploadBuffer(key, JSON.stringify(value), "application/json");
}

/** Save work.json after this many pieces: at most so many are done again after a restart. */
const SAVE_EVERY = 10;

/** How long a request waits for a replay being put together. */
const FINISH_MS = 10_000;

async function within(ms: number, done: Promise<unknown>): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), ms); });
  try {
    return await Promise.race([done.then(() => true), late]);
  } finally {
    clearTimeout(timer);
  }
}

export interface Stored {
  recordings: StoredRecording[];
  playlists: Map<string, string>;
  placed: Map<string, PlacedSegment[]>;
}

/**
 * The film as it is stored now, with every segment's moment. Throws NotYet
 * while the broadcast is on, or its replay is not written yet.
 */
export async function readFilm(services: RecordingServices, film: VodEntry[], manifest: Manifest, skewMs: number): Promise<Stored> {
  const { storage, streams, now } = services;
  // A phone asks in the moment after its stop: give the platform time to put
  // the replay together and work out its gaps. It must not do so after a swap.
  if (!(await within(FINISH_MS, finished(film.map((e) => e.id))))) throw new NotYet("reprisen sätts ihop");
  const recordings: StoredRecording[] = [];
  const playlists = new Map<string, string>();
  for (const entry of film) {
    const meta = streams.get(entry.id);
    if ((meta && !meta.stoppedAt) || (!entry.stoppedAt && !meta)) throw new NotYet(`${entry.id} sänds fortfarande`);
    const playlist = await storage.readFileIfExists(storage.vodPlaylistKey(entry.id));
    // The replay is put together a moment after the stop. One that never came
    // had no picture: the phone's is then all there is.
    const stopped = Date.parse(entry.stoppedAt ?? meta?.stoppedAt ?? "");
    if (playlist === null && now() - stopped < 5 * 60_000) throw new NotYet(`${entry.id} har ingen repris än`);
    if (playlist !== null) playlists.set(entry.id, playlist);

    const segments = readPlaylist(playlist ?? "");
    const savedAt = new Map<string, number>();
    const parts = new Set(segments.map((s) => Number(s.file.match(/^p(\d+)_/)?.[1] ?? 0)).filter((n) => n > 0 && n < PHONE_PART));
    for (const n of parts) {
      const timeline = await readJson<{ filename: string; savedAt: number }[]>(storage, `${entry.id}/p${n}.timeline.json`);
      for (const s of Array.isArray(timeline) ? timeline : []) savedAt.set(`p${n}_${s.filename}`, s.savedAt);
    }
    const filmedAt = new Map(Object.entries((await readJson<Record<string, number>>(storage, filmedKey(entry.id))) ?? {}));
    recordings.push({ id: entry.id, createdAt: Date.parse(entry.createdAt), playlist: segments, savedAt, filmedAt, pauses: entry.pauses ?? meta?.pauses ?? [] });
  }
  const live = manifest.events.flatMap((e) => (e.type === "live" ? [{ streamId: e.streamId, at: Date.parse(e.at) + skewMs }] : []));
  return { recordings, playlists, placed: placeBroadcast(recordings, live) };
}

// --- Presses ---

/** A press of the star, on the server's clock. */
interface Press {
  clientId: string;
  team: "own" | "opponent";
  label?: string;
  at: number;
  pressedAt: string;
}

/** A clip is saved this soon after its press: the wait for the picture, and the making. */
const PRESS_TO_CLIP_MS = 40_000;

function pressesOf(manifest: Manifest, skewMs: number): Press[] {
  return manifest.events
    .filter((e): e is ClipEvent => e.type === "clip")
    .map((e) => {
      const place = placeOf(manifest, e);
      const part = place && manifest.parts.find((p) => p.n === place.part);
      // The place in the recording is exact; the moment is only as good as the clock.
      const at = part ? Date.parse(part.startedAt) + place!.offset * 1000 : Date.parse(e.at);
      return { clientId: e.id, team: e.team, ...(e.label && { label: e.label }), at: at + skewMs, pressedAt: e.at };
    });
}

/** The guest space of the match, if it has one, whichever of its recordings made it. */
async function guestSpaceOf(services: RecordingServices, film: VodEntry[]): Promise<GuestSpace | undefined> {
  for (const entry of film) {
    const space = await services.guestSpaces.forStream(entry.id, entry.matchId);
    if (space) return space;
  }
  return undefined;
}

/** Which press a guest clip without one came from, going by when it was saved. */
function guestPressOf(clip: GuestClip, presses: Press[], taken: Set<string>): Press | undefined {
  if (clip.clientId) return presses.find((p) => p.clientId === clip.clientId);
  const saved = Date.parse(clip.createdAt);
  return presses
    .filter((p) => p.team === "opponent" && !taken.has(p.clientId) && saved >= p.at - 2_000 && saved - p.at <= PRESS_TO_CLIP_MS)
    .sort((a, b) => b.at - a.at)[0];
}

interface Highlights {
  own: { clip: HighlightClip; at: number; press?: Press }[];
  guest: { clip: GuestClip; at: number; press: Press }[];
  fresh: Press[];
  space?: GuestSpace;
}

/** Every highlight of the film: those there are, with their moment, and those still to be made. */
async function highlightsOf(services: RecordingServices, film: VodEntry[], manifest: Manifest, skewMs: number, stored: Stored): Promise<Highlights> {
  const { storage, pendingClips, deletedMarks } = services;
  const ids = new Set(film.map((e) => e.id));
  const presses = pressesOf(manifest, skewMs);
  for (const p of await pendingClips.forStreams(ids)) {
    if (presses.some((x) => x.clientId === p.clientId)) continue;
    presses.push({ clientId: p.clientId, team: p.team, ...(p.label && { label: p.label }), at: Date.parse(p.pressedAt) + skewMs, pressedAt: p.pressedAt });
  }
  presses.sort((a, b) => a.at - b.at);

  const taken = new Set<string>();
  const own: Highlights["own"] = [];
  const clips = (await storage.readClipsIndex()).filter((c) => ids.has(c.streamId));
  // Those that know their press first, so that none of the others takes it.
  for (const clip of [...clips].sort((a, b) => Number(!a.clientId) - Number(!b.clientId))) {
    if (clip.clientId) taken.add(clip.clientId);
    let press = presses.find((p) => p.clientId === clip.clientId);
    const span = press ? null : await spanOf(storage, clip, stored);
    if (!press && !clip.clientId && span) {
      press = presses.find((p) => p.team === "own" && !taken.has(p.clientId) && p.at >= span.start - 2_000 && p.at <= span.end + 3_000);
      if (press) taken.add(press.clientId);
    }
    const at = press?.at ?? (clip.pressedAt ? Date.parse(clip.pressedAt) + skewMs : span ? span.end - 2_000 : null);
    if (at !== null) own.push({ clip, at, ...(press && { press }) });
  }

  const space = await guestSpaceOf(services, film);
  const guest: Highlights["guest"] = [];
  for (const clip of [...(space?.clips ?? [])].sort((a, b) => Number(!a.clientId) - Number(!b.clientId))) {
    const press = guestPressOf(clip, presses, taken);
    if (!press) continue;
    taken.add(press.clientId);
    guest.push({ clip, at: press.at, press });
  }

  const fresh: Press[] = [];
  const kept = presses.filter((p) => taken.has(p.clientId)).map((p) => p.at);
  for (const p of presses) {
    if (taken.has(p.clientId)) continue;
    if (await deletedMarks.has("clip", p.clientId)) continue;
    if (kept.some((at) => Math.abs(p.at - at) < MIN_PRESS_INTERVAL_MS)) continue;
    kept.push(p.at);
    fresh.push(p);
  }
  return { own, guest, fresh, ...(space && { space }) };
}

/** When the picture of a clip was filmed, from the segments it plays. */
async function spanOf(storage: RecordingStorage, clip: HighlightClip, stored: Stored): Promise<{ start: number; end: number } | null> {
  const manifest = await storage.readFileIfExists(storage.clipManifestKey(clip.streamId, clip.id));
  if (manifest === null) return null;
  // A run that goes on after the swap finds the old segments only among the noted moments.
  const placed = new Map((stored.placed.get(clip.streamId) ?? []).map((s) => [s.file, s.start]));
  const filmed = stored.recordings.find((r) => r.id === clip.streamId)?.filmedAt;
  const segments = readPlaylist(manifest).flatMap((e) => {
    const start = placed.get(e.file) ?? filmed?.get(e.file);
    return start === undefined ? [] : [{ start, end: start + e.duration * 1000 }];
  });
  if (segments.length === 0) return null;
  return { start: segments[0].start, end: segments.at(-1)!.end };
}

// --- Is the upload needed? (#288) ---

/** A phone starts recording before its broadcast is up, and stops a moment after it. */
const START_SLACK_MS = 30_000;
const END_SLACK_MS = 15_000;

/**
 * Whether the phone's recording is worth uploading: why, or null when the
 * broadcast was whole and as good. Anything unclear is a yes.
 */
export async function whyNeeded(services: RecordingServices, manifest: Manifest, film: VodEntry[], skewMs: number): Promise<string | null> {
  if (film.length === 0) return "nothing was broadcast";
  if (manifest.events.some((e) => e.type === "drop" || e.type === "reduced")) return "the broadcast was interrupted or reduced";
  const rank = { low: 1, medium: 2, high: 3 };
  if (!manifest.liveQuality) return "the broadcast's quality is not known";
  if (manifest.parts.some((p) => rank[p.quality] > rank[manifest.liveQuality!])) return "the recording is better";
  if (film.length > 1) return "the broadcast was started again";
  if (film.some((e) => e.gaps?.length)) return "the broadcast has a gap";
  if ((await services.pendingClips.forStreams(film.map((e) => e.id))).length > 0) return "a highlight is waiting for its picture";

  const stored = await readFilm(services, film, manifest, skewMs);
  const { recordings, placed } = stored;
  if (recordings.some((r) => r.playlist.every((s) => pauseNumber(s.file) !== null || !r.savedAt.has(s.file)))) return "nothing tells when the broadcast was filmed";
  const { fresh, space } = await highlightsOf(services, film, manifest, skewMs, stored);
  const guestOpen = space ? deleteAfter(space).getTime() > services.now() : true;
  if (fresh.some((p) => p.team === "own" || guestOpen)) return "a highlight was never made";

  const broadcast = [...placed.values()].flat().map((s) => ({ start: s.start, end: s.start + s.duration * 1000 }));
  const parts = manifest.parts.filter((p) => p.pieces.length > 0);
  for (const [i, part] of parts.entries()) {
    const zero = Date.parse(part.startedAt) + skewMs;
    const last = part.pieces.at(-1)!;
    let from = zero + part.pieces[0].start * 1000 + (i === 0 ? START_SLACK_MS : 0);
    const to = zero + (last.start + last.duration) * 1000 - (i === parts.length - 1 ? END_SLACK_MS : 0);
    for (const b of broadcast) {
      if (b.end <= from) continue;
      if (b.start - from >= 5_000 || b.start >= to) break;
      from = b.end;
    }
    if (to - from >= 5_000) return "the recording has picture that the broadcast has not";
  }
  return null;
}

// --- The run ---

/**
 * Do what is left for a recording. With "clips" only the highlights whose
 * pieces are there; with "all" the whole replay. `stillWanted` throws
 * MatchGone when the match was deleted; it is asked between all steps.
 */
export async function processRecording(
  services: RecordingServices,
  job: JobInfo,
  manifest: Manifest,
  scope: "clips" | "all",
  stillWanted: () => void,
): Promise<void> {
  const { storage, log } = services;
  const run = new Run(services, job, manifest, stillWanted);
  try {
    await run.prepare();
    // A recording of a match that was never broadcast has no match to put its
    // clips on until its replay is ready.
    if (scope === "clips" && run.local) return;
    if (scope === "clips") {
      await run.highlightsOnly();
      return;
    }
    let plan = await readJson<Plan>(storage, planKey(job.recordingId));
    if (!plan) {
      await run.repackAll();
      plan = await run.makePlan();
    }
    await run.swap(plan);
    await run.remakeHighlights(plan.film.items, true);
    await run.renewCover(plan);
    log.info(`Recording ${job.recordingId}: the replay of ${plan.recordings.map((r) => r.id).join(", ")} is swapped`);
  } finally {
    await run.cleanUp();
  }
}

class Run {
  /** Nothing was broadcast: the match gets its replay from the phone alone. */
  readonly local: boolean;
  private film: VodEntry[] = [];
  private stored: Stored = { recordings: [], playlists: new Map(), placed: new Map() };
  private work: Work = { pieces: {}, clips: {} };
  private layout: Layout = [];
  private unsaved = 0;
  private dir: string | null = null;
  private header: { part: number; path: string } | null = null;

  constructor(
    private readonly services: RecordingServices,
    private readonly job: JobInfo,
    private readonly manifest: Manifest,
    private readonly stillWanted: () => void,
  ) {
    this.local = job.streamIds.length === 0;
  }

  private get storage(): RecordingStorage {
    return this.services.storage;
  }

  async prepare(): Promise<void> {
    const { job, manifest, storage } = this;
    const entries = await storage.readVodIndex();
    this.film = this.local ? entries.filter((e) => e.id === job.streamId) : filmsWith(entries, job.streamIds);
    if (!this.local && this.film.length === 0) throw new MatchGone();
    if (this.local) {
      this.stored = {
        recordings: [{ id: job.streamId, createdAt: this.phoneTime(manifest.startedAt), playlist: [], savedAt: new Map(), filmedAt: new Map(), pauses: [] }],
        playlists: new Map(),
        placed: new Map([[job.streamId, []]]),
      };
    } else {
      this.stored = await readFilm(this.services, this.film, manifest, job.skewMs);
    }
    this.work = (await readJson<Work>(storage, workKey(job.recordingId))) ?? this.work;
    // Decided once: a segment's folder must not change between two runs.
    if (!this.work.layout) {
      this.work.layout = layoutOf(this.stored.recordings, this.stored.placed);
      await this.save();
    }
    this.layout = this.work.layout;
  }

  async cleanUp(): Promise<void> {
    if (this.dir) await rm(this.dir, { recursive: true, force: true }).catch(() => {});
  }

  private phoneTime(iso: string): number {
    return Date.parse(iso) + this.job.skewMs;
  }

  private async save(): Promise<void> {
    await writeJson(this.storage, workKey(this.job.recordingId), this.work);
    this.unsaved = 0;
  }

  // --- Repackaging ---

  async repackAll(): Promise<void> {
    for (const part of this.manifest.parts) {
      for (const piece of part.pieces) await this.repack(part, piece);
    }
    if (this.unsaved > 0) await this.save();
  }

  /** One piece: fetched, repackaged, stored, and gone from the disk again. */
  private async repack(part: ManifestPart, piece: ManifestPiece): Promise<void> {
    this.stillWanted();
    const name = pieceName(part.n, piece.n);
    if (this.work.pieces[name]?.bytes === piece.bytes) return;

    const { recordingId } = this.job;
    this.dir ??= await mkdtemp(join(tmpdir(), "recording-"));
    if (this.header?.part !== part.n) {
      const path = join(this.dir, "init.mp4");
      await this.fetch(initName(part.n), part.initBytes, path);
      this.header = { part: part.n, path };
    }
    const path = join(this.dir, "piece.m4s");
    const out = join(this.dir, "out");
    const segments: DoneSegment[] = [];
    let bad: string | undefined;
    try {
      await this.fetch(name, piece.bytes, path);
      const made = await (this.services.repack ?? repackPiece)(this.header.path, path, out);
      checkPiece(piece, made);
      for (const [i, s] of made.entries()) {
        const middle = this.phoneTime(part.startedAt) + (s.start + s.duration / 2) * 1000;
        const recording = recordingAt(this.layout, middle);
        // feedOf() reads the part from the name. The recording's own id keeps it
        // from ever being the name of a segment that is there already.
        const file = `p${PHONE_PART + part.n}_${short(recordingId)}_${String(piece.n).padStart(5, "0")}${String(i).padStart(2, "0")}.ts`;
        await this.storage.uploadBuffer(`${recording}/${file}`, s.data, "video/mp2t");
        segments.push({ file, recording, start: s.start, duration: s.duration, bytes: s.data.length, sound: Math.min(s.sound, s.duration) });
      }
    } catch (err) {
      if (!(err instanceof BadPiece)) throw err;
      // The broadcast fills in for it, or it becomes a gap. Too many, and the check says no.
      bad = err.message.slice(0, 300);
      segments.length = 0;
      this.services.log.warn(`Recording ${recordingId}: ${name} cannot be used: ${bad}`);
    } finally {
      await rm(out, { recursive: true, force: true });
      await rm(path, { force: true });
    }
    this.work.pieces[name] = { bytes: piece.bytes, ...(bad && { bad }), segments };
    if (++this.unsaved >= SAVE_EVERY) await this.save();
  }

  private async fetch(name: string, bytes: number, path: string): Promise<void> {
    const key = uploadPrefix(this.job.recordingId) + name;
    // Asked first: a file sent again with another size is not fetched at all.
    if ((await this.storage.objectSize(key)) !== bytes) throw new NotUploaded(name);
    await this.storage.downloadToFile(key, path);
    const got = (await stat(path)).size;
    if (got !== bytes) throw new Error(`${name}: ${got} byte hämtade av ${bytes}`);
  }

  private phoneSegments(): PhoneSegment[] {
    return this.manifest.parts.flatMap((part) =>
      part.pieces.flatMap((piece) =>
        (this.work.pieces[pieceName(part.n, piece.n)]?.segments ?? []).map((s) => ({
          file: s.file, recording: s.recording, part: part.n, duration: s.duration,
          start: this.phoneTime(part.startedAt) + s.start * 1000,
        }))));
  }

  private phonePauses(): PhonePause[] {
    const { events } = this.manifest;
    return events.flatMap((e, i) => {
      if (e.type !== "pause") return [];
      const next = events.slice(i + 1).find((x) => x.type === "resume" || x.type === "pause");
      return [{ type: e.pauseType, at: this.phoneTime(e.at), ...(next?.type === "resume" && { resumedAt: this.phoneTime(next.at) }) }];
    });
  }

  // --- The new replay ---

  async makePlan(): Promise<Plan> {
    this.stillWanted();
    const { recordings, playlists, placed } = this.stored;
    const film = assembleFilm(recordings, placed, this.layout, this.phoneSegments(), this.phonePauses());
    await this.check(film);

    const gaps = gapsOf(film);
    const plan: Plan = {
      film,
      recordings: recordings.map((r) => {
        const items = film.items.filter((i) => i.recording === r.id);
        const pauses = film.pauses.filter((p) => p.recording === r.id);
        return {
          id: r.id,
          before: playlists.get(r.id) ?? null,
          after: playlistOf(items),
          durationSeconds: Math.round(secondsOf(items)),
          // One the film has no place for (a pause nobody came back from) is kept as it was.
          pauses: [...pauses.map(({ recording: _r, isNew: _n, ...p }) => p), ...r.pauses.filter((p) => !pauses.some((x) => x.n === p.n))],
          gaps: gaps.get(r.id) ?? [],
          // Those noted but never put in the old replay may lack their marker too.
          newPauses: pauses.map((p) => p.n).filter((n) => !r.playlist.some((e) => pauseNumber(e.file) === n)),
        };
      }),
    };
    await writeJson(this.storage, planKey(this.job.recordingId), plan);
    return plan;
  }

  private async check(film: Film): Promise<void> {
    const done = Object.entries(this.work.pieces).filter(([name]) => filesOf(this.manifest).has(name)).flatMap(([, p]) => p.segments);
    const old = [...this.stored.placed.values()].flat();

    // Every new segment really is in storage, whole.
    for (const { id } of this.stored.recordings) {
      const sizes = await this.storage.listSizes(`${id}/p`);
      const lost = new Set(done.filter((s) => s.recording === id && sizes.get(`${id}/${s.file}`) !== s.bytes).map((s) => s.file));
      if (lost.size === 0) continue;
      for (const [name, p] of Object.entries(this.work.pieces)) if (p.segments.some((s) => lost.has(s.file))) delete this.work.pieces[name];
      await this.save();
      throw new Error(`${lost.size} nya segment saknas i lagringen`);
    }

    const problem = problemWith(film, {
      oldSeconds: secondsOf(old),
      oldHasSound: await this.hasSound(old),
      promised: this.manifest.parts.flatMap((p) => p.pieces).reduce((sum, p) => sum + p.duration, 0),
      usable: secondsOf(done),
      withSound: done.reduce((sum, s) => sum + s.sound, 0),
    });
    if (problem) throw new RecordingFailed(problem);
  }

  /** Whether the replay as it is has sound: from a segment in the middle. */
  private async hasSound(old: PlacedSegment[]): Promise<boolean> {
    const sample = old[Math.floor(old.length / 2)];
    if (!sample) return false;
    let data: Buffer;
    try {
      data = await this.storage.downloadBuffer(`${sample.recording}/${sample.file}`);
    } catch (err) {
      if (isMissing(err)) return true;
      throw err;
    }
    try {
      return (measure(data)?.audioFrames ?? 0) > 0;
    } catch {
      return true; // cannot be told: then the new one must have sound
    }
  }

  /**
   * Carry the plan out. Everything the new playlists need is written first,
   * then each recording's index.m3u8, then what the match's card says.
   */
  async swap(plan: Plan): Promise<void> {
    const { storage, job } = this;
    for (const r of plan.recordings) {
      this.stillWanted();
      for (const n of r.newPauses) await uploadPauseSegments(storage as unknown as MinioClient, r.id, n);
      const filmed = (await readJson<Record<string, number>>(storage, filmedKey(r.id))) ?? {};
      for (const s of this.stored.placed.get(r.id) ?? []) filmed[s.file] ??= Math.round(s.start);
      for (const i of plan.film.items) if (i.recording === r.id && i.from !== "pause") filmed[i.file] = Math.round(i.start);
      await writeJson(storage, filmedKey(r.id), filmed);
      if (r.before !== null) await storage.uploadBuffer(backupKey(r.id, job.recordingId), r.before, "application/vnd.apple.mpegurl");
    }
    if (!this.local) {
      const there = new Set((await storage.readVodIndex()).map((e) => e.id));
      if (plan.recordings.some((r) => !there.has(r.id))) throw new MatchGone();
    }
    for (const r of plan.recordings) {
      this.stillWanted();
      await storage.uploadBuffer(storage.vodPlaylistKey(r.id), r.after, "application/vnd.apple.mpegurl");
    }
    const localRecording = { id: job.recordingId, at: new Date(this.services.now()).toISOString() };
    for (const r of plan.recordings) {
      const update: Partial<VodEntry> = { durationSeconds: r.durationSeconds, localRecording, gaps: r.gaps.length > 0 ? r.gaps : undefined, pauses: r.pauses.length > 0 ? r.pauses : undefined };
      if (this.local) await this.addMatch(r.id, update);
      else if (!(await storage.updateVodEntry(r.id, update))) throw new MatchGone();
    }
  }

  // --- A match that was never broadcast (#298) ---

  private async addMatch(streamId: string, replay: Partial<VodEntry>): Promise<void> {
    const { storage, services, manifest, job } = this;
    let entries: VodEntry[] = await storage.readVodIndex();
    if (!entries.some((e) => e.id === streamId)) {
      const match = await this.findMatch();
      const homeTeam = match?.ownTeam.name ?? (manifest.team || defaultHomeTeam);
      const awayTeam = match?.opponent.name ?? (manifest.opponent || defaultAwayTeam);
      const entry: VodEntry = {
        id: streamId,
        matchTitle: `${homeTeam} vs ${awayTeam}`,
        location: match ? match.venue ?? "" : clubManifest.venue,
        homeTeam,
        awayTeam,
        matchDate: match?.date ?? manifest.matchDate,
        cameraName: manifest.cameraName,
        hlsUrl: `/api/vod/${streamId}/playlist.m3u8`,
        createdAt: new Date(this.phoneTime(manifest.startedAt)).toISOString(),
        stoppedAt: new Date(this.endedAt()).toISOString(),
        ...(match && { matchId: match.id }),
        ...(job.cameraId && { cameraId: job.cameraId }),
        ...replay,
      };
      const result = this.resultFor(entry, entries);
      if (result) entry.result = result;
      const first = firstOfFilm(entry, entries);
      if (first) entry.continues = first;
      this.stillWanted();
      await storage.addVodEntry(entry);
      entries = [...entries, entry];
      services.log.info(`Recording ${job.recordingId}: replay ${streamId} made for ${entry.matchTitle} ${entry.matchDate}`);
    }
    // Filmed before one that is there already (uploaded in the other order):
    // the film then begins with this one.
    const entry = entries.find((e) => e.id === streamId)!;
    for (const later of entries) {
      if (later.id !== streamId && !entry.continues && sameFilm(entry, later) && later.createdAt > entry.createdAt && later.continues !== streamId) {
        await storage.updateVodEntry(later.id, { continues: streamId });
        // The admin's choice of cover is kept on the film's first.
        if (later.coverClipId && !entry.coverClipId) await storage.updateVodEntry(streamId, { coverClipId: later.coverClipId });
      }
    }
    this.film = [entry];
  }

  /** The match picked on the phone, or the day's match between those teams, made when there is none. */
  private async findMatch(): Promise<MatchSummary | null> {
    const { matches, log } = this.services;
    const { matchId, matchDate, team, opponent } = this.manifest;
    const picked = matchId ? await matches.summary(matchId) : null;
    if (picked) return picked;
    try {
      return await matches.forRecording(matchDate, team || defaultHomeTeam, opponent || defaultAwayTeam, { own: !!team, opponent: !!opponent });
    } catch (err) {
      log.warn(err, "Could not put the recording on a match");
      return null;
    }
  }

  /**
   * The result reported on the phone, unless the admin has already set one for
   * the match: a match shows its newest recording's, which would be this one.
   */
  private resultFor(entry: VodEntry, entries: VodEntry[]): MatchResult | undefined {
    const last = this.manifest.events.filter((e) => e.type === "result").at(-1);
    if (!last) return undefined;
    if (entry.matchId && entries.some((e) => e.matchId === entry.matchId && e.result?.setBy === "admin")) return undefined;
    return { home: last.home, away: last.away, setBy: "camera", setAt: new Date(this.phoneTime(last.at)).toISOString() };
  }

  /** When the match was over, as the phone saw it. */
  private endedAt(): number {
    const last = this.manifest.parts.filter((p) => p.pieces.length > 0).at(-1);
    const piece = last?.pieces.at(-1);
    const filmed = last && piece ? this.phoneTime(last.startedAt) + (piece.start + piece.duration) * 1000 : 0;
    return this.manifest.endedAt ? this.phoneTime(this.manifest.endedAt) : filmed || this.phoneTime(this.manifest.startedAt);
  }

  // --- Highlights (#290, #291) ---

  /** The highlights whose pieces are there, before the rest of the match is. */
  async highlightsOnly(): Promise<void> {
    const sizes = await this.storage.listSizes(uploadPrefix(this.job.recordingId));
    const files = filesOf(this.manifest);
    const has = (name: string) => sizes.get(uploadPrefix(this.job.recordingId) + name) === files.get(name);
    const presses = pressesOf(this.manifest, this.job.skewMs);
    for (const part of this.manifest.parts) {
      const zero = this.phoneTime(part.startedAt);
      for (const piece of part.pieces) {
        const start = zero + piece.start * 1000;
        const end = start + piece.duration * 1000;
        if (!presses.some((p) => end > p.at - 12_000 && start < p.at + 12_000)) continue;
        if (has(initName(part.n)) && has(pieceName(part.n, piece.n))) await this.repack(part, piece);
      }
    }
    if (this.unsaved > 0) await this.save();
    // Only the phone's picture: the replay itself is not touched yet.
    const items = this.phoneSegments().sort((a, b) => a.start - b.start).map((s): FilmItem => ({ ...s, from: "phone", joins: true }));
    await this.remakeHighlights(items, false);
  }

  /**
   * Make every highlight of the film from the new picture, with the id and the
   * file names it has. `swapped`: the replay is the new one, so a clip's place
   * in it is given in the new segments.
   */
  async remakeHighlights(items: FilmItem[], swapped: boolean): Promise<void> {
    const { services, job } = this;
    const { own, guest, fresh, space } = await highlightsOf(services, this.film, this.manifest, job.skewMs, this.stored);

    // One that fails is left as it was; storage failing stops the run, to be tried again.
    const each = async (id: string, make: () => Promise<void>): Promise<boolean> => {
      this.stillWanted();
      try {
        await make();
        return true;
      } catch (err) {
        if (!isFfmpegError(err) && !isMissing(err)) throw err;
        services.log.warn(err, `Recording ${job.recordingId}: highlight ${id} could not be made`);
        return false;
      }
    };

    for (const { clip, at, press } of own) {
      const window = clipWindow(items, at);
      if (window?.some((i) => i.from === "phone")) await each(clip.id, () => this.makeOwn(clip.streamId, window, swapped, press, clip));
    }
    const guestEnds = space ? deleteAfter(space).getTime() : this.matchEnd() + GUEST_RETENTION_MS;
    const guestOpen = guestEnds > services.now();
    if (guestOpen && space) {
      for (const { clip, at, press } of guest) {
        const window = clipWindow(items, at);
        if (window?.some((i) => i.from === "phone")) await each(clip.id, () => this.remakeGuest(space.id, clip, window, press));
      }
    }
    for (const press of fresh) {
      const window = clipWindow(items, press.at);
      if (!window) continue;
      if (press.team === "opponent" && !guestOpen) continue;
      // The press itself may arrive at the same time (late-clips.ts): one of us makes the clip.
      await pressLock(press.clientId, async () => {
        const made = await each(press.clientId, () => press.team === "own"
          ? this.makeOwn(recordingAt(this.layout, press.at), window, swapped, press)
          : this.makeGuest(window, press));
        if (made) await services.pendingClips.remove((p) => p.clientId === press.clientId);
      });
    }
    // A highlight for a guest space that is gone will never be made.
    if (!guestOpen) {
      const ids = new Set(this.film.map((e) => e.id));
      await services.pendingClips.remove((p) => p.team === "opponent" && ids.has(p.streamId));
    }
    await this.save();
  }

  /** The end of the match, which the guest space's 14 days are counted from. */
  private matchEnd(): number {
    const stopped = this.local ? [] : this.film.map((e) => Date.parse(e.stoppedAt ?? "")).filter(Number.isFinite);
    return Math.max(this.endedAt(), ...stopped);
  }

  private async render(window: FilmItem[]): Promise<{ mp4: Buffer; jpg: Buffer | null }> {
    const segments: { key: string; data: Buffer }[] = [];
    for (const i of window) {
      const key = `${i.recording}/${i.file}`;
      segments.push({ key, data: await this.storage.downloadBuffer(key) });
    }
    const mp4 = await convertSegmentsToMp4(segments);
    const jpg = await extractThumbnail(mp4, 2).catch((err) => {
      this.services.log.warn(err, "A highlight got no picture");
      return null;
    });
    return { mp4, jpg };
  }

  private async makeOwn(streamId: string, window: FilmItem[], swapped: boolean, press: Press | undefined, existing?: HighlightClip): Promise<void> {
    const { storage, services } = this;
    const id = existing?.id ?? newClipId(press!.clientId);
    const manifest = playlistOf(window);
    const version = versionOf(window);
    // Before the swap the clip keeps its place in the old replay, which is the
    // one being watched; a new one is given the place nearest to it.
    const startSegment = swapped
      ? window.find((i) => i.recording === streamId)?.file
      : existing ? existing.startSegment : this.stored.placed.get(streamId)?.find((s) => s.start + s.duration * 1000 > window[0].start)?.file;

    if (existing && this.work.clips[id] === version) {
      if (existing.startSegment !== startSegment) await this.updateClip(existing, { startSegment });
      return;
    }

    const { mp4, jpg } = await this.render(window);
    // A shared clip may only fetch segments from its own recording's folder.
    for (const i of window) {
      if (i.recording !== streamId) await storage.uploadBuffer(`${streamId}/${i.file}`, await storage.downloadBuffer(`${i.recording}/${i.file}`), "video/mp2t");
    }
    this.stillWanted();
    const clips = await storage.readClipsIndex();
    if (existing ? !clips.some((c) => c.id === id) : press && (await services.deletedMarks.has("clip", press.clientId))) return;
    if (!existing && clips.some((c) => c.clientId === press!.clientId && c.id !== id)) return;

    await storage.uploadBuffer(storage.clipMp4Key(streamId, id), mp4, "video/mp4");
    if (jpg) await storage.uploadBuffer(storage.clipThumbnailKey(streamId, id), jpg, "image/jpeg");
    await storage.uploadBuffer(storage.clipManifestKey(streamId, id), manifest, "application/vnd.apple.mpegurl");
    const made: Partial<HighlightClip> = {
      mp4Url: `/api/clips/${id}/media/${id}.mp4`,
      // The version is for whatever remembers a picture by its address: the
      // link preview with the sponsor's logo, and the page itself.
      ...(jpg && { thumbnailUrl: `/api/clips/${id}/media/${id}.jpg?v=${version}` }),
      durationSeconds: Math.round(secondsOf(window) * 10) / 10,
      startSegment,
      ...(press && { clientId: press.clientId, pressedAt: press.pressedAt }),
    };
    if (existing || clips.some((c) => c.id === id)) {
      await this.updateClip({ id, streamId }, made);
    } else {
      const clip: HighlightClip = {
        id, streamId, hlsUrl: `/api/clips/${id}/playlist.m3u8`, durationSeconds: 0,
        createdAt: new Date(press!.at).toISOString(),
        ...(press!.label && { label: press!.label }),
        ...made,
      };
      await storage.addClipEntry(clip);
      services.liveClips.get(streamId)?.push(clip);
    }
    this.work.clips[id] = version;
  }

  private async updateClip(clip: { id: string; streamId: string }, update: Partial<HighlightClip>): Promise<void> {
    if (!(await this.storage.updateClipEntry(clip.id, update))) {
      // Deleted while it was being made: its files go again.
      await this.storage.deletePrefix(`clips/${clip.streamId}/${clip.id}.`);
      return;
    }
    const live = this.services.liveClips.get(clip.streamId)?.find((c) => c.id === clip.id);
    if (live) Object.assign(live, update);
  }

  private async remakeGuest(spaceId: string, clip: GuestClip, window: FilmItem[], press: Press): Promise<void> {
    const { services, storage } = this;
    const version = versionOf(window);
    if (this.work.clips[clip.id] === version) return;
    const { mp4, jpg } = await this.render(window);
    const there = async () => (await services.guestSpaces.get(spaceId))?.clips.some((c) => c.id === clip.id) ?? false;
    if (!(await there())) return;
    await storage.uploadBuffer(guestMp4Key(spaceId, clip.id), mp4, "video/mp4");
    if (jpg) await storage.uploadBuffer(guestThumbnailKey(spaceId, clip.id), jpg, "image/jpeg");
    // GuestSpaces has no public way to change a clip. This is its own
    // serialised read-modify-write, so nothing else's change is lost.
    await services.guestSpaces["update"]((spaces) => {
      const found = spaces.find((s) => s.id === spaceId)?.clips.find((c) => c.id === clip.id);
      if (!found) return false;
      found.durationSeconds = Math.round(secondsOf(window) * 10) / 10;
      if (jpg) found.thumbnailUrl = `/api/guest/clips/${clip.id}/media/${clip.id}.jpg`;
      found.clientId ??= press.clientId;
      found.pressedAt ??= press.pressedAt;
      return true;
    });
    if (!(await there())) await storage.deletePrefix(`guest/${spaceId}/${clip.id}.`);
    this.work.clips[clip.id] = version;
  }

  private async makeGuest(window: FilmItem[], press: Press): Promise<void> {
    const { services, storage } = this;
    const recording = recordingAt(this.layout, press.at);
    const entry = this.film.find((e) => e.id === recording) ?? this.film[0];
    if (!entry) return;
    const id = newClipId(press.clientId);
    const { mp4, jpg } = await this.render(window);
    this.stillWanted();
    if (await services.deletedMarks.has("clip", press.clientId)) return;
    if (await services.guestSpaces.findPress(press.clientId)) return;
    const before = await guestSpaceOf(services, this.film);
    let spaceId = before?.id;
    if (!spaceId) {
      // Noted before anything is stored under it: after a cut-off here, files in
      // a space that never came to be would be left for good.
      if (!this.work.guestSpace) {
        this.work.guestSpace = await services.guestSpaces.spaceIdFor(entry.id, entry.matchId);
        await this.save();
      }
      spaceId = this.work.guestSpace;
    } else if (this.work.guestSpace && this.work.guestSpace !== spaceId) {
      // A press that arrived meanwhile made the space under another id.
      await storage.deletePrefix(`guest/${this.work.guestSpace}/`);
      delete this.work.guestSpace;
    }
    await storage.uploadBuffer(guestMp4Key(spaceId, id), mp4, "video/mp4");
    if (jpg) await storage.uploadBuffer(guestThumbnailKey(spaceId, id), jpg, "image/jpeg");
    const clip: GuestClip = {
      id,
      mp4Url: `/api/guest/clips/${id}/media/${id}.mp4`,
      ...(jpg && { thumbnailUrl: `/api/guest/clips/${id}/media/${id}.jpg` }),
      durationSeconds: Math.round(secondsOf(window) * 10) / 10,
      createdAt: new Date(press.at).toISOString(),
      ...(press.label && { label: press.label }),
      streamId: entry.id,
      clientId: press.clientId,
      pressedAt: press.pressedAt,
    };
    const space = await services.guestSpaces.addClip({
      streamId: entry.id,
      ...(entry.matchId && { matchId: entry.matchId }),
      homeTeam: entry.homeTeam,
      awayTeam: entry.awayTeam,
      ...(entry.location && { venue: entry.location }),
      matchDate: entry.matchDate,
      // The 14 days are counted from the match, not from the upload.
      endedAt: new Date(this.matchEnd()).toISOString(),
    }, spaceId, clip);
    if (entry.result && !space.result) await services.guestSpaces.noteResult(space.streamIds[0], entry.result);
  }

  // --- Cover ---

  /** The frame on the match's card, from the better picture. Without it the old one, or none, stays. */
  async renewCover(plan: Plan): Promise<void> {
    for (const r of plan.recordings) {
      this.stillWanted();
      const seg = pickCoverSegment(plan.film.items.filter((i) => i.recording === r.id && i.from === "phone"));
      if (!seg) continue;
      try {
        const frame = await extractSegmentFrame(await this.storage.downloadBuffer(`${r.id}/${seg.file}`), 1280);
        await this.storage.uploadBuffer(coverKey(r.id), frame, "image/jpeg");
        await this.storage.updateVodEntry(r.id, { frameCover: true });
      } catch (err) {
        this.services.log.warn(err, `Could not renew the cover of ${r.id}`);
      }
    }
  }
}

/** A clip's id is what opens a shared link, so it must not be possible to guess; made from the press, it is the same when made again. */
function newClipId(clientId: string): string {
  return crypto.createHmac("sha256", `${config.API_KEY}\0clip`).update(clientId).digest("hex").slice(0, 16);
}

/** Says which picture a clip is made from. */
function versionOf(window: FilmItem[]): string {
  return crypto.createHash("sha256").update(window.map((i) => i.file).join()).digest("hex").slice(0, 8);
}

/** A segment is not in storage, as opposed to storage not answering. */
function isMissing(err: unknown): boolean {
  const name = (err as { name?: string })?.name;
  return name === "NoSuchKey" || name === "NotFound";
}

/** ffmpeg could not make something, as opposed to storage failing. */
function isFfmpegError(err: unknown): boolean {
  const e = err as { cmd?: unknown; stderr?: unknown };
  return typeof e?.cmd === "string" || typeof e?.stderr === "string";
}

/** What came out of a piece against what the phone said it holds. */
function checkPiece(piece: ManifestPiece, made: RepackedSegment[]): void {
  if (made.length === 0) {
    if (piece.duration > 0.5) throw new BadPiece("ingen bild");
    return;
  }
  if (Math.abs(made[0].start - piece.start) > 1.5) throw new BadPiece(`börjar vid ${made[0].start} s, inte ${piece.start} s`);
  const seconds = secondsOf(made);
  if (Math.abs(seconds - piece.duration) > 1.5) throw new BadPiece(`${seconds} s film, inte ${piece.duration} s`);
}

/** As when a broadcast starts (streams.ts): one camera, one match, within twelve hours (#264). */
function sameFilm(a: VodEntry, b: VodEntry): boolean {
  return !!a.matchId && a.matchId === b.matchId && !!a.cameraId && a.cameraId === b.cameraId &&
    Math.abs(Date.parse(a.createdAt) - Date.parse(b.createdAt)) <= CHAIN_WINDOW_MS;
}

/** The first recording of the film this one continues, or undefined when it is the first. */
function firstOfFilm(entry: VodEntry, entries: VodEntry[]): string | undefined {
  const earlier = entries
    .filter((e) => e.id !== entry.id && sameFilm(entry, e) && e.createdAt <= entry.createdAt)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  return earlier && filmKey(earlier);
}

// --- Cleaning up ---

/**
 * Seven days after the swap: the old replay goes, but not what is still
 * played. A clip that could not be remade keeps its segments. Anything that
 * cannot be read stops the cleaning, so a hiccup never deletes a clip's picture.
 */
export async function deleteOldReplay(storage: RecordingStorage, recordingId: string): Promise<number> {
  const plan = await readJson<Plan>(storage, planKey(recordingId));
  if (!plan) return 0;
  const there = new Set((await storage.readVodIndex()).map((e) => e.id));
  let deleted = 0;
  for (const r of plan.recordings) {
    if (r.before === null || !there.has(r.id)) continue;
    const current = await storage.readFileIfExists(storage.vodPlaylistKey(r.id));
    if (current === null) continue;
    const used = new Set(readPlaylist(current).map((e) => e.file));
    for (const key of (await storage.listSizes(`clips/${r.id}/`)).keys()) {
      if (!key.endsWith(".m3u8")) continue;
      for (const e of readPlaylist((await storage.readFileIfExists(key)) ?? "")) used.add(e.file);
    }
    // The pause markers are few and small, and films.ts puts them between recordings.
    const old = readPlaylist(r.before).map((e) => e.file).filter((f) => !used.has(f) && pauseNumber(f) === null);
    await storage.deleteKeys([...new Set(old)].map((f) => `${r.id}/${f}`).concat(backupKey(r.id, recordingId)));
    deleted += old.length;
  }
  return deleted;
}
