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
 *                  run only carries the plan out, as long as it is still about
 *                  the replay there is: another camera's recording of the same
 *                  match may have been swapped in meanwhile.
 *
 * The order is: repackage every piece into new segments beside the old ones
 * (nobody sees them), put the film together, check it, then swap each
 * recording's playlist by writing its index.m3u8. The old segments stay for
 * seven days, so a viewer in the middle of the old replay goes on watching,
 * and so do clips that could not be remade. If the check fails nothing has
 * been changed.
 *
 * The phone deletes its files when the recording is `done`, and they may be the
 * only copy. So nothing that can pass is taken for an answer: a server without
 * room or memory is tried again (server-trouble.ts), and a piece that cannot be
 * used, where the broadcast has no picture either, is told to the caller, who
 * lets the phone keep its files although the replay is swapped.
 *
 * Other work goes first: every ffmpeg runs at the lowest priority, and while
 * something is being broadcast the run rests between its steps.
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
import { markFeedRestarts } from "./playlist-rewrite.js";
import { uploadPauseSegments } from "./pause-segments.js";
import type { PendingClips } from "./pending-clips.js";
import { filesOf, initName, pieceName, placeOf, type ClipEvent, type Manifest, type ManifestPart, type ManifestPiece } from "./recording-manifest.js";
import { BadPiece, repackPiece, type RepackedSegment } from "./recording-repack.js";
import { graphicAnchors, recordedScoreboards } from "./recording-ograf.js";
import { readScoreboard, scoreboardKey, scoreboardOf, type SegmentScoreboard } from "./scoreboard.js";
import { measure } from "./recording-ts.js";
import { isServerTrouble } from "./server-trouble.js";
import {
  assembleFilm, clipWindow, gapsOf, layoutOf, pauseFile, pauseNumber, PHONE_PART, placeBroadcast, playlistOf, problemWith,
  isPhoneSegment, readPlaylist, recordingAt, secondsOf, uncoveredSeconds,
  type Film, type FilmItem, type Layout, type PhonePause, type PhoneSegment, type PlacedSegment, type StoredRecording,
} from "./recording-timeline.js";
import { savedGraphics } from "./graphics.js";
import type { StreamMeta } from "./state.js";
import type { HighlightClip, MatchResult, RecordedPause, RecordingGap, VodEntry } from "./types.js";

export type RecordingStorage = Pick<MinioClient,
  | "readFileIfExists" | "uploadBuffer" | "downloadBuffer" | "downloadToFile" | "objectSize" | "listSizes" | "deleteKeys" | "deletePrefix"
  | "presignPut" | "readVodIndex" | "addVodEntry" | "updateVodEntry" | "removeVodEntry" | "removeClipEntries" | "readClipsIndex" | "addClipEntry" | "updateClipEntry"
  | "vodPlaylistKey" | "clipManifestKey" | "clipMp4Key" | "clipThumbnailKey">;

export type Log = Pick<FastifyBaseLogger, "info" | "warn" | "error">;

/** What the processing uses of the rest of the platform. */
export interface RecordingServices {
  storage: RecordingStorage;
  pendingClips: PendingClips;
  deletedMarks: DeletedMarks;
  guestSpaces: GuestSpaces;
  matches: Pick<MatchSchedule,
    | "summary" | "forRecording" | "get" | "findByTeams" | "moveNotice" | "recordingOnlyOver" | "removeIfEmpty" | "setMvp" | "clearMvp">;
  /** Streams in memory: those still on, and those just stopped. */
  streams: Map<string, StreamMeta>;
  /** The clips of streams in memory, which the live page lists. */
  liveClips: Map<string, HighlightClip[]>;
  log: Log;
  now: () => number;
  /** Whether something else needs the machine: a broadcast that is on, above all. */
  busy?: () => boolean;
  repack?: typeof repackPiece;
  rest?: (ms: number) => Promise<void>;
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
  /** Counts how many times the phone has asked. Pieces that could not be used are tried again each time. */
  attempt: number;
}

/** The check said no, or the recording cannot be used. The message is for the admin, in Swedish. */
export class RecordingFailed extends Error {}
/**
 * The match has been deleted, and that was noted (deleted-marks.ts): stop, and
 * leave nothing behind. Never thrown because an entry is missing from the index:
 * it is written without waiting when a broadcast starts and can fail, and the
 * phone's recording may then be the only copy of the match.
 */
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
  scoreboard?: SegmentScoreboard;
}

interface Work {
  layout?: Layout;
  /** Pieces the server could not repackage although it could another one, how many times in this `attempt`. */
  troubled?: { attempt: number; pieces: Record<string, number> };
  /** By the piece's file name. `bytes` tells a piece that was filmed or sent anew, `attempt` when a bad one was tried. */
  pieces: Record<string, { bytes: number; bad?: string; attempt?: number; segments: DoneSegment[] }>;
  /** What each highlight was last made from, so it is not made twice. */
  clips: Record<string, string>;
  /** Recordings that were not in the index, and are put there with the swap. */
  restored?: string[];
  /** The id the opponent's space gets, when the first clip in it is made here. */
  guestSpace?: string;
}

interface Plan {
  /** Made when the phone asked for this time: the next time, more of its pieces may be usable. */
  attempt: number;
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
    /** Files of earlier plans for the same recording, to be deleted with those of `before`. */
    old?: string[];
  }[];
  /** Recordings of the film that the phone has nothing of. They are left as they are, but for a gap at their beginning that the phone has filled. */
  gaps?: { id: string; gaps: RecordingGap[] }[];
}

async function readJson<T>(storage: RecordingStorage, key: string): Promise<T | null> {
  const raw = await storage.readFileIfExists(key);
  return raw === null ? null : (JSON.parse(raw) as T);
}

function writeJson(storage: RecordingStorage, key: string, value: unknown): Promise<void> {
  return storage.uploadBuffer(key, JSON.stringify(value), "application/json");
}

/**
 * ffmpeg can blame the server for what is wrong with a piece. One that fails in
 * this many runs, minutes apart, while another piece goes through is the reason itself.
 */
const TROUBLED_RUNS = 3;
/** Pieces in a row that fail before it is asked whether the server works at all. */
const TROUBLED_IN_ROW = 3;

/** A piece could not be repackaged, and it was not said to be the piece's fault. */
class PieceTrouble extends Error {
  constructor(readonly piece: string, readonly bytes: number, cause: unknown) {
    super(`${piece}: ${(cause as Error)?.message ?? cause}`, { cause });
  }
}

/** Save work.json after this many pieces: at most so many are done again after a restart. */
const SAVE_EVERY = 10;

/**
 * While something else needs the machine, rest this many times as long as each
 * step took: a quarter of the time is spent working. A piece of 10 s takes a
 * second or two, so a whole match is still ready within a few hours.
 */
const REST_FACTOR = 3;
const MAX_REST_MS = 20_000;

/** How long a request waits for a replay being put together. */
const FINISH_MS = 10_000;

const sleep = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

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
 * The broadcast's replay, put together from its parts when that failed at the
 * stop: `playlist` was never written, or lacks a whole part whose segments are
 * in storage. Otherwise the phone's recording would replace picture that only
 * the broadcast has. Null when there is nothing to put right.
 *
 * As playlist-stitcher.ts does it, but from the files that are there: whatever
 * failed at the stop may have kept a part's list from being written too.
 */
async function stitchAgain({ storage, deletedMarks, log }: RecordingServices, id: string, playlist: string | null): Promise<string | null> {
  const partOf = (file: string) => Number(file.match(/^p(\d+)_.*\.ts$/)?.[1] ?? 0);
  const listed = readPlaylist(playlist ?? "").map((s) => s.file);
  // Swapped already: what is left out was left out on purpose.
  if (listed.some(isPhoneSegment)) return null;

  const stored = [...await storage.listSizes(`${id}/p`)].filter(([, bytes]) => bytes > 0).map(([key]) => key.slice(id.length + 1)).sort();
  const there = new Set(stored);
  const parts = [...new Set(stored.map(partOf))].filter((n) => n > 0 && n < PHONE_PART).sort((a, b) => a - b);
  if (parts.length === 0 || parts.every((n) => listed.some((f) => partOf(f) === n))) return null;

  const lines: string[] = [];
  let longest = 4;
  const add = (segments: { file: string; duration: number }[]) => {
    if (lines.length > 0) lines.push("#EXT-X-DISCONTINUITY");
    for (const s of segments) lines.push(`#EXTINF:${s.duration.toFixed(6)},`, s.file);
    longest = Math.max(longest, ...segments.map((s) => Math.ceil(s.duration)));
  };
  let before: number | undefined;
  for (const n of parts) {
    for (let pause = before ?? n; pause < n; pause++) if (there.has(pauseFile(pause))) add([{ file: pauseFile(pause), duration: 4 }]);
    before = n;
    const timeline = await readJson<{ filename: string; duration: number }[]>(storage, `${id}/p${n}.timeline.json`);
    const told = Array.isArray(timeline)
      ? timeline.map((s) => ({ file: `p${n}_${s.filename}`, duration: s.duration }))
      : readPlaylist((await storage.readFileIfExists(`${id}/p${n}.m3u8`)) ?? "");
    const known = told.filter((s) => there.has(s.file));
    // The last ones may have been saved without being noted.
    const noted = new Set(known.map((s) => s.file));
    const run = (f: string) => Number(f.match(/^p\d+_r(\d+)_/)?.[1] ?? 0);
    const rest = stored.filter((f) => partOf(f) === n && !noted.has(f)).sort((a, b) => run(a) - run(b) || a.localeCompare(b)).map((file) => ({ file, duration: known.at(-1)?.duration ?? 2 }));
    add([...known, ...rest]);
  }
  const made = markFeedRestarts([
    "#EXTM3U", "#EXT-X-VERSION:3", "#EXT-X-PLAYLIST-TYPE:VOD", `#EXT-X-TARGETDURATION:${longest}`, "#EXT-X-MEDIA-SEQUENCE:0",
    ...lines, "#EXT-X-ENDLIST", "",
  ].join("\n"));
  await storage.uploadBuffer(storage.vodPlaylistKey(id), made, "application/vnd.apple.mpegurl");
  if (await deletedMarks.has("stream", id)) {
    await storage.deleteKeys([storage.vodPlaylistKey(id)]);
    throw new MatchGone();
  }
  log.warn(`The replay of ${id} was not whole. Put together again from its ${parts.length} parts`);
  return made;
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
    let playlist = await storage.readFileIfExists(storage.vodPlaylistKey(entry.id));
    // The replay is put together a moment after the stop. One that never came
    // failed, or had no picture: the phone's is then all there is.
    const stopped = Date.parse(entry.stoppedAt ?? meta?.stoppedAt ?? "");
    if (playlist === null && now() - stopped < 5 * 60_000) throw new NotYet(`${entry.id} har ingen repris än`);
    if (!entry.localRecording) playlist = (await stitchAgain(services, entry.id, playlist)) ?? playlist;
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

/**
 * Whether the phone's recording is worth uploading: why, or null when the
 * broadcast was whole and as good. Anything unclear is a yes.
 */
export async function whyNeeded(services: RecordingServices, manifest: Manifest, film: VodEntry[], skewMs: number): Promise<string | null> {
  if (film.length === 0) return "nothing was broadcast";
  if (manifest.streamIds.some((id) => !film.some((e) => e.id === id))) return "a recording of the broadcast is not known";
  if (manifest.events.some((e) => e.type === "drop" || e.type === "reduced")) return "the broadcast was interrupted or reduced";
  const rank = { low: 1, medium: 2, high: 3 };
  if (!manifest.liveQuality) return "the broadcast's quality is not known";
  if (manifest.parts.some((p) => rank[p.quality] > rank[manifest.liveQuality!])) return "the recording is better";
  if (film.length > 1) return "the broadcast was started again";
  if (film.some((e) => e.gaps?.length)) return "the broadcast has a gap";
  if ((await services.pendingClips.forStreams(film.map((e) => e.id))).length > 0) return "a highlight is waiting for its picture";

  const stored = await readFilm(services, film, manifest, skewMs);
  const { recordings, placed } = stored;
  // The phone deletes its copy on the answer, so the playlist's word is not enough.
  for (const r of recordings) {
    const sizes = await services.storage.listSizes(`${r.id}/p`);
    if (r.playlist.some((s) => !sizes.get(`${r.id}/${s.file}`))) return "some of the broadcast's picture is not in storage";
  }
  if (recordings.some((r) => r.playlist.every((s) => pauseNumber(s.file) !== null || !r.savedAt.has(s.file)))) return "nothing tells when the broadcast was filmed";
  const { fresh, space } = await highlightsOf(services, film, manifest, skewMs, stored);
  const guestOpen = space ? deleteAfter(space).getTime() > services.now() : true;
  if (fresh.some((p) => p.team === "own" || guestOpen)) return "a highlight was never made";

  // The latency estimate can put the first frame before the stream was
  // even created. Anchor that run to creation, retaining its actual length.
  const [recording] = recordings;
  const segments = placed.get(recording.id) ?? [];
  if (!segments.length || segments.some((s) => !recording.savedAt.has(s.file) && !recording.filmedAt.has(s.file))) {
    return "the broadcast's coverage is uncertain";
  }
  const offset = Math.max(0, recording.createdAt - segments[0].start);
  const broadcast = segments.map((s) => ({ start: s.start + offset, end: s.start + offset + s.duration * 1000 }));
  // Include both edges. Even a short switch to local-only may be the only
  // copy of a play. Compare at the millisecond precision of the timeline.
  for (const part of manifest.parts) {
    if (!part.pieces.length) continue;
    const zero = Date.parse(part.startedAt) + skewMs;
    const last = part.pieces.at(-1)!;
    let from = Math.round(zero + part.pieces[0].start * 1000);
    const to = Math.round(zero + (last.start + last.duration) * 1000);
    for (const b of broadcast) {
      if (Math.round(b.start) > from || from >= to) break;
      from = Math.max(from, Math.round(b.end));
    }
    if (!(from >= to)) return "the recording has picture that the broadcast has not";
  }
  return null;
}

// --- The run ---

/**
 * Whether the admin has removed this match from the schedule (#298). Only for a
 * recording nothing was broadcast of: a match that was is deleted by its
 * recordings. Both must say so, as a removal that failed may have been noted.
 */
export async function matchRemoved(
  { deletedMarks, matches }: Pick<RecordingServices, "deletedMarks" | "matches">,
  { matchId, streamIds }: { matchId?: string; streamIds: string[] },
): Promise<boolean> {
  if (!matchId || streamIds.length > 0) return false;
  return (await deletedMarks.has("match", matchId)) && (await matches.summary(matchId)) === null;
}

/**
 * Do what is left for a recording. With "clips" only the highlights whose
 * pieces are there; with "all" the whole replay. `stillWanted` throws
 * MatchGone when the match was deleted; it is asked between all steps.
 *
 * `swapped` is told as soon as viewers have the new replay: what comes after may
 * still fail, and then the old one must be cleaned away all the same. `newest`
 * gives the manifest with what the photographer has said since of which match it
 * was, asked just before the match gets its replay.
 *
 * Returns how many seconds of the match only the phone can have: pieces that
 * could not be used, where the broadcast has no picture. While there are any,
 * the phone must keep its files.
 */
export async function processRecording(
  services: RecordingServices,
  job: JobInfo,
  manifest: Manifest,
  scope: "clips" | "all",
  stillWanted: () => void,
  swapped: () => Promise<unknown> = async () => {},
  newest: (manifest: Manifest) => Promise<Manifest> = async (m) => m,
): Promise<{ unusableSeconds: number }> {
  const { storage, log } = services;
  const run = new Run(services, job, manifest, stillWanted, newest);
  try {
    await run.prepare();
    // A match that was never broadcast, or that the platform has lost, has
    // nothing to put its clips on until its replay is ready.
    if (scope === "clips") {
      if (!run.restores) await run.highlightsOnly();
      return { unusableSeconds: 0 };
    }
    let plan = await readJson<Plan>(storage, planKey(job.recordingId));
    if (!plan || !(await run.stands(plan))) {
      await run.repackAll();
      plan = await run.makePlan(plan);
    }
    await run.swap(plan);
    await swapped();
    await run.remakeHighlights(plan.film.items, true);
    await run.renewCover(plan);
    log.info(`Recording ${job.recordingId}: the replay of ${plan.recordings.map((r) => r.id).join(", ")} is swapped`);
    return { unusableSeconds: run.unusable(plan) };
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
    private manifest: Manifest,
    private readonly stillWanted: () => void,
    private readonly newest: (manifest: Manifest) => Promise<Manifest>,
  ) {
    this.local = job.streamIds.length === 0;
  }

  private get storage(): RecordingStorage {
    return this.services.storage;
  }

  /** Whether some of the film is not in the index (yet). */
  get restores(): boolean {
    return (this.work.restored ?? []).length > 0;
  }

  async prepare(): Promise<void> {
    const { job, manifest, storage } = this;
    this.work = (await readJson<Work>(storage, workKey(job.recordingId))) ?? this.work;
    const entries = await storage.readVodIndex();
    // Also those the film was divided among before a restart: their folders have its picture.
    const ids = this.local ? [job.streamId] : [...new Set([...job.streamIds, ...(this.work.layout ?? []).map((l) => l.recording)])];
    await this.notDeleted(ids);
    this.film = this.local ? entries.filter((e) => e.id === job.streamId) : filmsWith(entries, ids);
    const missing = ids.filter((id) => !this.film.some((e) => e.id === id));
    this.film = [...this.film, ...missing.map((id) => this.entryOf(id))].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    if (missing.length > 0 && !this.local) {
      this.services.log.warn(`Recording ${job.recordingId}: ${missing.join(", ")} not among the recordings, and not deleted. Made again from the phone's`);
    }
    if (this.local) {
      this.stored = {
        recordings: [{ id: job.streamId, createdAt: this.phoneTime(manifest.startedAt), playlist: [], savedAt: new Map(), filmedAt: new Map(), pauses: [] }],
        playlists: new Map(),
        placed: new Map([[job.streamId, []]]),
      };
    } else {
      // What the broadcast left in storage is used also when its entry is gone.
      this.stored = await readFilm(this.services, this.film, manifest, job.skewMs);
    }
    const restored = [...new Set([...(this.work.restored ?? []), ...missing])];
    // Kept between runs, as a segment's folder must not change. But a match can
    // have been filmed on since its highlights were made.
    this.layout = layoutOf(this.stored.recordings, this.stored.placed, this.work.layout);
    const grown = !this.work.layout || this.layout.some((l) => !this.work.layout!.some((k) => k.recording === l.recording));
    if (grown) this.moveHome();
    if (grown || restored.length > (this.work.restored ?? []).length) {
      this.work.layout = this.layout;
      this.work.restored = restored;
      await this.save();
    }
  }

  /** Pieces whose segments now belong in another recording's folder are repackaged into it. */
  private moveHome(): void {
    for (const part of this.manifest.parts) {
      for (const piece of part.pieces) {
        const name = pieceName(part.n, piece.n);
        const away = this.work.pieces[name]?.segments.some((s) =>
          recordingAt(this.layout, this.phoneTime(part.startedAt) + (s.start + s.duration / 2) * 1000) !== s.recording);
        if (away) delete this.work.pieces[name];
      }
    }
  }

  /** Throws MatchGone when the deletion of any of these is noted: the only thing that says a match is deleted. */
  private async notDeleted(ids: string[]): Promise<void> {
    this.stillWanted();
    for (const id of ids) if (await this.services.deletedMarks.has("stream", id)) throw new MatchGone();
    if (await matchRemoved(this.services, { matchId: this.manifest.matchId, streamIds: this.job.streamIds })) throw new MatchGone();
  }

  /** Let others at the machine after something that took `ms`. */
  private async rest(ms: number): Promise<void> {
    if (!this.services.busy?.()) return;
    await (this.services.rest ?? sleep)(Math.min(MAX_REST_MS, ms * REST_FACTOR));
  }

  /**
   * The entry of a recording that has none: from the stream if it is still in
   * memory, else from the rest of its film and the phone. Its match is looked
   * up when it is stored.
   */
  private entryOf(id: string): VodEntry {
    const { job, manifest } = this;
    const meta = this.services.streams.get(id);
    const [rest] = this.film;
    const began = (): number => {
      const start = this.phoneTime(manifest.startedAt);
      const from = this.work.layout?.find((l) => l.recording === id)?.from;
      if (from) return from;
      const nth = job.streamIds.indexOf(id);
      if (nth <= 0) return start;
      const live = manifest.events.find((e) => e.type === "live" && e.streamId === id);
      return live ? this.phoneTime(live.at) : start + nth;
    };
    const homeTeam = meta?.homeTeam ?? rest?.homeTeam ?? (manifest.team || defaultHomeTeam);
    const awayTeam = meta?.awayTeam ?? rest?.awayTeam ?? (manifest.opponent || defaultAwayTeam);
    const matchId = meta?.matchId ?? rest?.matchId ?? manifest.matchId;
    const cameraId = meta?.cameraId ?? rest?.cameraId ?? job.cameraId;
    const stoppedAt = meta ? meta.stoppedAt : new Date(this.endedAt()).toISOString();
    const graphics = rest || meta ? savedGraphics(rest ? rest.graphics : meta?.graphics) : undefined;
    return {
      id,
      matchTitle: `${homeTeam} vs ${awayTeam}`,
      location: rest?.location ?? clubManifest.venue,
      homeTeam,
      awayTeam,
      matchDate: rest?.matchDate ?? manifest.matchDate,
      cameraName: rest?.cameraName ?? manifest.cameraName,
      hlsUrl: `/api/vod/${id}/playlist.m3u8`,
      createdAt: meta?.createdAt ?? new Date(began()).toISOString(),
      ...(stoppedAt && { stoppedAt }),
      ...(meta?.pauses && { pauses: meta.pauses }),
      ...(matchId && { matchId }),
      ...(cameraId && { cameraId }),
      ...(graphics && { graphics }),
    };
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

  repackAll(): Promise<void> {
    return this.repackEach(this.manifest.parts.flatMap((part) => part.pieces.map((piece) => ({ part, piece }))));
  }

  /**
   * Repackage these. One that the server seems to be in trouble with does not
   * stop the others: if they go through, it is the piece.
   */
  private async repackEach(list: { part: ManifestPart; piece: ManifestPiece }[]): Promise<void> {
    const troubled: PieceTrouble[] = [];
    let row = 0;
    for (const { part, piece } of list) {
      try {
        if (await this.repack(part, piece)) row = 0;
      } catch (err) {
        if (!(err instanceof PieceTrouble)) throw err;
        this.services.log.warn(`Recording ${this.job.recordingId}: trouble with ${err.message}`);
        troubled.push(err);
        if (++row < TROUBLED_IN_ROW) continue;
        if (!(await this.serverWorks())) throw err;
        row = 0;
      }
    }
    if (troubled.length > 0) {
      if (!(await this.serverWorks())) throw troubled[0];
      const { attempt } = this.job;
      if (this.work.troubled?.attempt !== attempt) this.work.troubled = { attempt, pieces: {} };
      const runs = this.work.troubled.pieces;
      for (const t of troubled) {
        runs[t.piece] = (runs[t.piece] ?? 0) + 1;
        if (runs[t.piece] >= TROUBLED_RUNS) this.work.pieces[t.piece] = { bytes: t.bytes, bad: t.message.slice(0, 300), attempt, segments: [] };
      }
      await this.save();
      const again = troubled.find((t) => runs[t.piece] < TROUBLED_RUNS);
      if (again) throw again;
    }
    if (this.unsaved > 0) await this.save();
  }

  /** Whether the server can repackage the largest piece that it has been able to before. */
  private async serverWorks(): Promise<boolean> {
    const good = this.manifest.parts
      .flatMap((part) => part.pieces.map((piece) => ({ part, piece })))
      .filter(({ part, piece }) => this.work.pieces[pieceName(part.n, piece.n)]?.segments.length)
      .sort((a, b) => b.piece.bytes - a.piece.bytes)[0];
    if (!good) return false;
    try {
      await this.withPiece(good.part, good.piece, async () => {});
      return true;
    } catch (err) {
      if (err instanceof PieceTrouble) return false;
      throw err;
    }
  }

  /** One piece: fetched, repackaged, stored, and gone from the disk again. */
  private async repack(part: ManifestPart, piece: ManifestPiece): Promise<boolean> {
    this.stillWanted();
    const name = pieceName(part.n, piece.n);
    const done = this.work.pieces[name];
    if (done?.bytes === piece.bytes && (!done.bad || done.attempt === this.job.attempt)) return false;

    const began = performance.now();
    const { recordingId, attempt } = this.job;
    const segments: DoneSegment[] = [];
    let bad: string | undefined;
    try {
      await this.withPiece(part, piece, async (made) => {
        checkPiece(piece, made);
        for (const [i, s] of made.entries()) {
          const middle = this.phoneTime(part.startedAt) + (s.start + s.duration / 2) * 1000;
          const recording = recordingAt(this.layout, middle);
          // feedOf() reads the part from the name. The recording's own id keeps it
          // from ever being the name of a segment that is there already.
          const file = `p${PHONE_PART + part.n}_${short(recordingId)}_${String(piece.n).padStart(5, "0")}${String(i).padStart(2, "0")}.ts`;
          await this.storage.uploadBuffer(`${recording}/${file}`, s.data, "video/mp2t");
          const scoreboard = scoreboardOf(s.data, file);
          segments.push({ file, recording, start: s.start, duration: s.duration, bytes: s.data.length,
            sound: Math.min(s.sound, s.duration), ...(scoreboard && { scoreboard }) });
        }
      });
    } catch (err) {
      if (!(err instanceof BadPiece)) throw err;
      // The broadcast fills in for it, or it becomes a gap. Too many, and the check says no.
      bad = err.message.slice(0, 300);
      segments.length = 0;
      this.services.log.warn(`Recording ${recordingId}: ${name} cannot be used: ${bad}`);
    }
    this.work.pieces[name] = { bytes: piece.bytes, ...(bad && { bad, attempt }), segments };
    if (++this.unsaved >= SAVE_EVERY) await this.save();
    await this.rest(performance.now() - began);
    return true;
  }

  /** Fetch a piece and repackage it on the disk, where nothing is left of it afterwards. */
  private async withPiece(part: ManifestPart, piece: ManifestPiece, use: (made: RepackedSegment[]) => Promise<void>): Promise<void> {
    this.dir ??= await mkdtemp(join(tmpdir(), "recording-"));
    if (this.header?.part !== part.n) {
      const path = join(this.dir, "init.mp4");
      this.header = null;
      await this.fetch(initName(part.n), part.initBytes, path);
      this.header = { part: part.n, path };
    }
    const name = pieceName(part.n, piece.n);
    const path = join(this.dir, "piece.m4s");
    const out = join(this.dir, "out");
    try {
      await this.fetch(name, piece.bytes, path);
      let made: RepackedSegment[];
      try {
        made = await (this.services.repack ?? repackPiece)(this.header.path, path, out);
      } catch (err) {
        throw err instanceof BadPiece ? err : new PieceTrouble(name, piece.bytes, err);
      }
      await use(made);
    } finally {
      await rm(out, { recursive: true, force: true });
      await rm(path, { force: true });
    }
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
      return [{ type: e.pauseType, said: Date.parse(e.at), at: this.phoneTime(e.at), ...(next?.type === "resume" && { resumedAt: this.phoneTime(next.at) }) }];
    });
  }

  // --- The new replay ---

  /**
   * Whether a plan is still about the replay there is. Another recording of the
   * match may have been swapped in since, and its picture must not be undone,
   * nor segments pointed at that have been deleted.
   */
  async stands(plan: Plan): Promise<boolean> {
    if (plan.attempt !== this.job.attempt) return false;
    for (const r of plan.recordings) {
      const now = await this.storage.readFileIfExists(this.storage.vodPlaylistKey(r.id));
      if (now !== r.before && now !== r.after) return false;
      const sizes = await this.storage.listSizes(`${r.id}/p`);
      if (readPlaylist(r.after).some((s) => isPhoneSegment(s.file) && !sizes.get(`${r.id}/${s.file}`))) return false;
    }
    return true;
  }

  /** Seconds of the match that are only in pieces that could not be used. */
  unusable(plan: Plan): number {
    return uncoveredSeconds(plan.film, this.manifest.parts.flatMap((part) =>
      part.pieces
        .filter((piece) => this.work.pieces[pieceName(part.n, piece.n)]?.bad)
        .map((piece) => ({ start: this.phoneTime(part.startedAt) + piece.start * 1000, duration: piece.duration }))));
  }

  /** `earlier`: the plan this one takes the place of. */
  async makePlan(earlier: Plan | null = null): Promise<Plan> {
    this.stillWanted();
    const { recordings, playlists, placed } = this.stored;
    const film = assembleFilm(recordings, placed, this.layout, this.phoneSegments(), this.phonePauses());
    await this.check(film);

    const gaps = gapsOf(film);
    const itemsOf = (id: string) => film.items.filter((i) => i.recording === id);
    // Only what the phone has something of is written, and what would otherwise be in no list.
    const changed = recordings.filter((r) => {
      const items = itemsOf(r.id);
      return items.some((i) => i.from === "phone") || (items.length > 0 && !!this.work.restored?.includes(r.id));
    });
    const left = recordings.filter((r) => !changed.includes(r)).flatMap((r) => {
      const noted = this.film.find((e) => e.id === r.id)?.gaps;
      const first = itemsOf(r.id)[0]?.file;
      if (!noted?.some((g) => g.before === first)) return [];
      const still = gaps.get(r.id)?.filter((g) => g.before === first) ?? [];
      return [{ id: r.id, gaps: [...still, ...noted.filter((g) => g.before !== first)] }];
    });
    const oldOf = (id: string): string[] => {
      const r = earlier?.recordings.find((x) => x.id === id);
      return r ? [...new Set([...(r.old ?? []), ...readPlaylist(r.before ?? "").map((e) => e.file), ...readPlaylist(r.after).map((e) => e.file)])] : [];
    };
    const plan: Plan = {
      attempt: this.job.attempt,
      film,
      ...(left.length > 0 && { gaps: left }),
      recordings: changed.map((r) => {
        const items = itemsOf(r.id);
        const old = oldOf(r.id);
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
          ...(old.length > 0 && { old }),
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
    const phone = this.manifest.parts.flatMap(part => part.pieces.flatMap(piece =>
      (this.work.pieces[pieceName(part.n, piece.n)]?.segments ?? []).map(segment => ({
        ...segment, part: part.n, offset: segment.start,
      }))));
    const anchors = graphicAnchors(this.manifest, phone);
    const scoreboards = recordedScoreboards(this.manifest, phone);
    for (const r of plan.recordings) {
      this.stillWanted();
      for (const n of r.newPauses) await uploadPauseSegments(storage as unknown as MinioClient, r.id, n);
      const filmed = (await readJson<Record<string, number>>(storage, filmedKey(r.id))) ?? {};
      for (const s of this.stored.placed.get(r.id) ?? []) filmed[s.file] ??= Math.round(s.start);
      for (const i of plan.film.items) if (i.recording === r.id && i.from !== "pause") filmed[i.file] = Math.round(i.start);
      await writeJson(storage, filmedKey(r.id), filmed);
      await this.savePhoneScoreboard(r.id, plan.film.items, phone, anchors, scoreboards).catch(err => {
        this.services.log.warn(err, `Could not save graphics for the replacement video of ${r.id}`);
      });
      // The first one is the replay as it was before this recording, also when it is swapped again.
      const backup = backupKey(r.id, job.recordingId);
      if (r.before !== null && (await storage.objectSize(backup)) === null) await storage.uploadBuffer(backup, r.before, "application/vnd.apple.mpegurl");
    }
    const ids = plan.recordings.map((r) => r.id);
    await this.notDeleted(ids);
    for (const r of plan.recordings) {
      this.stillWanted();
      await storage.uploadBuffer(storage.vodPlaylistKey(r.id), r.after, "application/vnd.apple.mpegurl");
    }
    const localRecording = { id: job.recordingId, at: new Date(this.services.now()).toISOString() };
    for (const r of plan.recordings) {
      const update: Partial<VodEntry> = { durationSeconds: r.durationSeconds, localRecording, gaps: r.gaps.length > 0 ? r.gaps : undefined, pauses: r.pauses.length > 0 ? r.pauses : undefined };
      if (!(await storage.updateVodEntry(r.id, update))) await this.addEntry(r.id, ids, update);
    }
    for (const { id, gaps } of plan.gaps ?? []) await storage.updateVodEntry(id, { gaps: gaps.length > 0 ? gaps : undefined });
    if (this.restores) await this.joinFilm(ids);
    // Deleted between the look and the writing: then it has come back, and goes again.
    await this.notDeleted(ids);
  }

  private async savePhoneScoreboard(recording: string, items: FilmItem[], phone: DoneSegment[],
    anchors: ReturnType<typeof graphicAnchors>, scoreboards: ReturnType<typeof recordedScoreboards>): Promise<void> {
    const included = new Set(items.filter(item => item.recording === recording && item.from === "phone").map(item => item.file));
    const additions: SegmentScoreboard[] = [];
    for (const segment of phone) {
      if (segment.recording !== recording || !included.has(segment.file)) continue;
      const stored = segment.scoreboard;
      const key = `${recording}/${segment.file}`;
      const fromLog = scoreboards.get(key);
      const eventAnchors = anchors.get(key);
      if (stored?.matchAnchors) {
        additions.push(stored);
      } else if (fromLog || eventAnchors) {
        const pictures = new Map<number, number | null>(eventAnchors);
        for (const [at, matchTime] of fromLog?.matchAnchors ?? []) pictures.set(at, matchTime);
        const matchAnchors = [...pictures].sort((a, b) => a[0] - b[0]);
        additions.push({
          file: segment.file, last: fromLog?.last ?? stored?.last ?? matchAnchors.at(-1)![0],
          changes: fromLog?.changes ?? stored?.changes ?? [], matchAnchors,
        });
      } else if (stored) additions.push(stored);
    }
    if (additions.length === 0) return;
    const previous = await readScoreboard(this.storage, recording, PHONE_PART);
    const merged = new Map([...previous, ...additions].map(record => [record.file, record]));
    await writeJson(this.storage, scoreboardKey(recording, PHONE_PART), [...merged.values()]);
  }

  // --- A match that is not in the index: never broadcast (#298), or lost ---

  private async addEntry(id: string, ids: string[], replay: Partial<VodEntry>): Promise<void> {
    const { storage, services, job } = this;
    await this.notDeleted(ids);
    if (!this.work.restored?.includes(id)) {
      // Lost while this was going on
      this.work.restored = [...(this.work.restored ?? []), id];
      await this.save();
    }
    this.manifest = await this.newest(this.manifest);
    // Nothing but the phone says what a match that was never broadcast is.
    if (this.local) this.film = [];
    const entries = await storage.readVodIndex();
    const entry: VodEntry = { ...(this.film.find((e) => e.id === id) ?? this.entryOf(id)), ...replay };
    const match = await matchFor(services, { ...this.manifest, matchId: entry.matchId });
    if (match) {
      entry.matchId = match.id;
      entry.homeTeam = match.ownTeam.name;
      entry.awayTeam = match.opponent.name;
      entry.matchTitle = `${entry.homeTeam} vs ${entry.awayTeam}`;
      entry.location = match.venue ?? "";
      entry.matchDate = match.date;
    } else {
      delete entry.matchId;
    }
    const result = this.resultFor(entry, entries, ids);
    if (result) entry.result ??= result;
    await storage.addVodEntry(entry);
    services.log.info(`Recording ${job.recordingId}: replay ${id} made for ${entry.matchTitle} ${entry.matchDate}`);
  }

  private async joinFilm(ids: string[]): Promise<void> {
    await joinFilm(this.storage, ids, this.work.restored!);
    this.film = (await this.storage.readVodIndex()).filter((e) => ids.includes(e.id)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  /**
   * The result reported on the phone, unless the admin has already set one for
   * the match: a match shows its newest recording's, which would be this one.
   */
  private resultFor(entry: VodEntry, entries: VodEntry[], ids: string[]): MatchResult | undefined {
    const last = this.manifest.events.filter((e) => e.type === "result").at(-1);
    if (!last) return undefined;
    if (entries.some((e) => ids.includes(e.id) && e.result)) return undefined;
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
    const wanted: { part: ManifestPart; piece: ManifestPiece }[] = [];
    for (const part of this.manifest.parts) {
      const zero = this.phoneTime(part.startedAt);
      for (const piece of part.pieces) {
        const start = zero + piece.start * 1000;
        const end = start + piece.duration * 1000;
        if (!presses.some((p) => end > p.at - 12_000 && start < p.at + 12_000)) continue;
        if (has(initName(part.n)) && has(pieceName(part.n, piece.n))) wanted.push({ part, piece });
      }
    }
    await this.repackEach(wanted);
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
        if (isServerTrouble(err) || (!isFfmpegError(err) && !isMissing(err))) throw err;
        services.log.warn(err, `Recording ${job.recordingId}: highlight ${id} could not be made`);
        return false;
      }
    };
    const thenRest = async (work: () => Promise<unknown>): Promise<void> => {
      const began = performance.now();
      await work();
      await this.rest(performance.now() - began);
    };

    for (const { clip, at, press } of own) {
      const window = clipWindow(items, at);
      if (window?.some((i) => i.from === "phone")) await thenRest(() => each(clip.id, () => this.makeOwn(clip.streamId, window, swapped, press, clip)));
    }
    const guestEnds = space ? deleteAfter(space).getTime() : this.matchEnd() + GUEST_RETENTION_MS;
    const guestOpen = guestEnds > services.now();
    if (guestOpen && space) {
      for (const { clip, at, press } of guest) {
        const window = clipWindow(items, at);
        if (window?.some((i) => i.from === "phone")) await thenRest(() => each(clip.id, () => this.remakeGuest(space.id, clip, window, press)));
      }
    }
    for (const press of fresh) {
      const window = clipWindow(items, press.at);
      if (!window) continue;
      if (press.team === "opponent" && !guestOpen) continue;
      // The press itself may arrive at the same time (late-clips.ts): one of us makes the clip.
      await thenRest(() => pressLock(press.clientId, async () => {
        const made = await each(press.clientId, () => press.team === "own"
          ? this.makeOwn(recordingAt(this.layout, press.at), window, swapped, press)
          : this.makeGuest(window, press));
        if (made) await services.pendingClips.remove((p) => p.clientId === press.clientId);
      }));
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
    const mp4 = await convertSegmentsToMp4(segments, { background: true });
    const jpg = await extractThumbnail(mp4, 2, { background: true }).catch((err) => {
      if (isServerTrouble(err)) throw err;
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
    const clientId = existing ? existing.clientId : press!.clientId;
    if (clientId && (await services.deletedMarks.has("clip", clientId))) return;
    // One without a press of its own leaves no mark when it is deleted.
    if (existing && !clientId && !clips.some((c) => c.id === id)) return;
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
    if (clips.some((c) => c.id === id)) {
      await this.updateClip({ id, streamId }, made);
    } else {
      const clip: HighlightClip = {
        // One that is there but not in the index, and not deleted, is put back as it was.
        ...(existing ?? { createdAt: new Date(press!.at).toISOString(), ...(press!.label && { label: press!.label }), durationSeconds: 0 }),
        id, streamId, hlsUrl: `/api/clips/${id}/playlist.m3u8`,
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
      // A press that arrived meanwhile made the space under another id. Or the
      // match turned out to be another: then others may have clips in the old one.
      if (!(await services.guestSpaces.get(this.work.guestSpace))) await storage.deletePrefix(`guest/${this.work.guestSpace}/`);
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
      // Storage failing is worth another try: without a cover from the
      // broadcast there would be none. A frame that cannot be made is not.
      const data = await this.storage.downloadBuffer(`${r.id}/${seg.file}`);
      const frame = await extractSegmentFrame(data, 1280, { background: true }).catch((err) => {
        if (isServerTrouble(err)) throw err;
        this.services.log.warn(err, `Could not renew the cover of ${r.id}`);
        return null;
      });
      if (!frame) continue;
      await this.storage.uploadBuffer(coverKey(r.id), frame, "image/jpeg");
      await this.storage.updateVodEntry(r.id, { frameCover: true });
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

/**
 * Make one film of `ids`, and of what the same camera filmed besides of the
 * match that those in `made` have just been put on, whatever order it all
 * arrived in. Safe to repeat.
 */
export async function joinFilm(storage: RecordingStorage, ids: string[], made: string[]): Promise<void> {
  const entries = await storage.readVodIndex();
  const added = entries.filter((e) => made.includes(e.id));
  const keys = new Set(entries.filter((e) => ids.includes(e.id) || added.some((m) => sameFilm(m, e))).map(filmKey));
  const film = entries.filter((e) => keys.has(filmKey(e))).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const [first, ...rest] = film;
  if (!first) return;
  // Keep the first existing film's look even when restored footage starts before it.
  const original = groupFilms(entries.filter((e) => !made.includes(e.id) && keys.has(filmKey(e))))
    .map(([head]) => head).sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
  const graphics = original ? original.graphics : first.graphics;
  const coverClipId = first.coverClipId ?? rest.find((e) => e.coverClipId)?.coverClipId;
  if (first.continues || coverClipId !== first.coverClipId || graphics !== first.graphics) {
    await storage.updateVodEntry(first.id, { continues: undefined, coverClipId, graphics });
  }
  for (const e of rest) if (e.continues !== first.id) await storage.updateVodEntry(e.id, { continues: first.id });
}

/** The match picked on the phone, or the day's match between those teams, made when there is none. */
export async function matchFor(
  { matches, log }: RecordingServices,
  { matchId, matchDate, team, opponent }: Pick<Manifest, "matchId" | "matchDate" | "team" | "opponent">,
): Promise<MatchSummary | null> {
  const picked = matchId ? await matches.summary(matchId) : null;
  if (picked) return picked;
  try {
    return await matches.forRecording(matchDate, team || defaultHomeTeam, opponent || defaultAwayTeam, { own: !!team, opponent: !!opponent });
  } catch (err) {
    log.warn(err, "Could not put the recording on a match");
    return null;
  }
}

/** As when a broadcast starts (streams.ts): one camera, one match, within twelve hours (#264). */
function sameFilm(a: VodEntry, b: VodEntry): boolean {
  return !!a.matchId && a.matchId === b.matchId && !!a.cameraId && a.cameraId === b.cameraId &&
    Math.abs(Date.parse(a.createdAt) - Date.parse(b.createdAt)) <= CHAIN_WINDOW_MS;
}

// --- Cleaning up ---

/**
 * Seven days after the swap: the old replay goes, but not what is still
 * played, also of what was made for a swap that never came about. A clip that
 * could not be remade keeps its segments. Anything that
 * cannot be read stops the cleaning, so a hiccup never deletes a clip's picture.
 * Null when a recording or its playlist is missing without having been deleted:
 * then nothing is, for what is left may be all there is of the match.
 */
export async function deleteOldReplay(services: Pick<RecordingServices, "storage" | "deletedMarks">, recordingId: string): Promise<number | null> {
  const { storage, deletedMarks } = services;
  const plan = await readJson<Plan>(storage, planKey(recordingId));
  if (!plan) return 0;
  const there = new Set((await storage.readVodIndex()).map((e) => e.id));
  const playlists = new Map<string, string>();
  for (const r of plan.recordings) {
    if (await deletedMarks.has("stream", r.id)) continue;
    const current = there.has(r.id) ? await storage.readFileIfExists(storage.vodPlaylistKey(r.id)) : null;
    if (current === null) return null;
    playlists.set(r.id, current);
  }
  let deleted = 0;
  for (const r of plan.recordings) {
    const current = playlists.get(r.id);
    if (current === undefined) continue;
    const used = new Set(readPlaylist(current).map((e) => e.file));
    for (const key of (await storage.listSizes(`clips/${r.id}/`)).keys()) {
      if (!key.endsWith(".m3u8")) continue;
      for (const e of readPlaylist((await storage.readFileIfExists(key)) ?? "")) used.add(e.file);
    }
    // The pause markers are few and small, and films.ts puts them between recordings.
    const old = [...new Set([...(r.old ?? []), ...readPlaylist(r.before ?? "").map((e) => e.file), ...readPlaylist(r.after).map((e) => e.file)])].filter((f) => !used.has(f) && pauseNumber(f) === null);
    await storage.deleteKeys(old.map((f) => `${r.id}/${f}`).concat(backupKey(r.id, recordingId)));
    deleted += old.length;
  }
  return deleted;
}
