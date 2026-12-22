/**
 * Films: what viewers get of a match filmed by one camera (#264–#266).
 *
 * A camera whose app was closed long enough starts a new recording. The first
 * recording of a match and the ones that continue it are one film. Each
 * recording keeps its own files and its own entry in the VOD index, where
 * `continues` names the first. Everything that shows, counts, shares or
 * deletes recordings goes through here, so that nobody has to think about it
 * again. A recording on its own, which every older one is, is a film of one.
 */
import type { FastifyBaseLogger } from "fastify";
import { collectors, minio, streamMeta, type StreamMeta } from "./state.js";
import { findGaps, type TimelinePart, type TimelineSegment } from "./gaps.js";
import { buildPartList, stitchPlaylist } from "./playlist-stitcher.js";
import { markFeedRestarts, rewriteSegmentUris } from "./playlist-rewrite.js";
import { isPhoneSegment, readPlaylist } from "./recording-timeline.js";
import type { RecordedPause, VodEntry } from "./types.js";
import { appendOgrafEvent, readOgrafHistory } from "./ograf-history.js";

/** A new recording continues an earlier one only if that was made this recently. */
export const CHAIN_WINDOW_MS = 12 * 60 * 60 * 1000;

/** Length of the pause card between two parts (see pause-segments.ts). */
const PAUSE_CARD_SECONDS = 4;

// ============================
// Which recordings are one film
// ============================

type Linked = Pick<VodEntry, "id" | "createdAt"> & { continues?: string };

/** The film a recording is in, by the id of its first recording. */
export function filmKey(recording: { id: string; continues?: string }): string {
  return recording.continues ?? recording.id;
}

/** Recordings put together into films, each in the order it was filmed. */
export function groupFilms<T extends Linked>(recordings: T[]): T[][] {
  const films = new Map<string, T[]>();
  for (const r of recordings) {
    const film = films.get(filmKey(r));
    if (film) film.push(r);
    else films.set(filmKey(r), [r]);
  }
  for (const film of films.values()) {
    film.sort((a, b) => Number(!!a.continues) - Number(!!b.continues) || a.createdAt.localeCompare(b.createdAt));
  }
  return [...films.values()];
}

/** Every recording of the film that `id` is in, in order. Empty when there is none. */
export function recordingsOfFilm(vods: VodEntry[], id: string): VodEntry[] {
  const key = filmKey(vods.find((v) => v.id === id) ?? { id });
  return groupFilms(vods.filter((v) => filmKey(v) === key))[0] ?? [];
}

/** The ids of every recording of the film a stream is in, in order; the stream's own when it is alone. */
export async function filmRecordingIds(streamId: string): Promise<string[]> {
  const ids = recordingsOfFilm(await minio.readVodIndex(), streamId).map((v) => v.id);
  return ids.includes(streamId) ? ids : [...ids, streamId];
}

/** The film a stream is in: the id of its first recording. */
export async function filmIdOf(streamId: string): Promise<string> {
  return (await filmRecordingIds(streamId))[0];
}

/** Persist and retrieve match events under the first recording of the film. */
export async function appendFilmOgrafEvent(recording: string, matchId: string, event: unknown): Promise<void> {
  await appendOgrafEvent(minio, await filmIdOf(recording), matchId, event);
}

export async function readFilmOgrafHistory(recording: string, matchId: string) {
  return readOgrafHistory(minio, await filmIdOf(recording), matchId);
}

/** Whether the camera stopped filming during a pause, rather than mid-play. */
function endedInPause(entry: VodEntry): RecordedPause | undefined {
  const last = entry.pauses?.at(-1);
  return last?.at && !last.resumedAt ? last : undefined;
}

// ============================
// A film as the API shows it
// ============================

/** A film: its first recording's entry, with what is true of the whole. */
export type Film = Omit<VodEntry, "cameraId" | "continues" | "localRecording"> & {
  /** Every recording in it, in order. */
  recordingIds: string[];
};

/** The result of a film: the one set last, should two recordings have one each. */
export function filmResult(recordings: Pick<VodEntry, "result">[]): VodEntry["result"] {
  return recordings
    .map((r) => r.result)
    .filter((r) => r !== undefined)
    .sort((a, b) => a.setAt.localeCompare(b.setAt))
    .at(-1);
}

/** One film from its recordings, in order. It has no `stoppedAt` while any of them is on. */
export function presentFilm(recordings: VodEntry[]): Film {
  const [first] = recordings;
  // Which camera it was, and that it sent its own picture, is for the platform to know, not for viewers.
  const { cameraId: _camera, continues: _continues, localRecording: _local, ...film } = first;
  if (recordings.length === 1) return { ...film, recordingIds: [first.id] };

  const ofRecording = (r: VodEntry) => (r === first ? {} : { recording: r.id });
  const pauses = recordings.flatMap((r) => (r.pauses ?? []).map((p) => ({ ...p, ...ofRecording(r) })));
  const gaps = recordings.flatMap((r) => (r.gaps ?? []).map((g) => ({ ...g, ...ofRecording(r) })));
  const lengths = recordings.map((r) => r.durationSeconds).filter((s) => s !== undefined);
  const cards = recordings.filter((r, i) => i < recordings.length - 1 && endedInPause(r)).length;
  const on = recordings.some((r) => !r.stoppedAt);
  return {
    ...film,
    recordingIds: recordings.map((r) => r.id),
    stoppedAt: on ? undefined : recordings[recordings.length - 1].stoppedAt,
    durationSeconds: lengths.length ? lengths.reduce((a, b) => a + b, 0) + cards * PAUSE_CARD_SECONDS : undefined,
    result: filmResult(recordings),
    pauses: pauses.length ? pauses : undefined,
    gaps: gaps.length ? gaps : undefined,
  };
}

/** Each recording's result, which is its film's. */
export function resultsByRecording(vods: VodEntry[]): Map<string, NonNullable<VodEntry["result"]>> {
  const results = new Map<string, NonNullable<VodEntry["result"]>>();
  for (const film of groupFilms(vods)) {
    const result = filmResult(film);
    if (result) for (const r of film) results.set(r.id, result);
  }
  return results;
}

// ============================
// The film's playlist
// ============================

/** The lines of a playlist that are about its segments. */
function segmentLines(manifest: string): string[] {
  const body = manifest
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !/^#(EXTM3U|EXT-X-(VERSION|PLAYLIST-TYPE|TARGETDURATION|MEDIA-SEQUENCE|DISCONTINUITY-SEQUENCE|INDEPENDENT-SEGMENTS|ENDLIST)\b)/.test(l));
  while (body[0] === "#EXT-X-DISCONTINUITY") body.shift();
  while (body.at(-1) === "#EXT-X-DISCONTINUITY") body.pop();
  return body.some((l) => !l.startsWith("#")) ? body : [];
}

/**
 * The playlist of a whole film, made when it is asked for: the recordings'
 * own playlists after each other, the stored files left as they are. Null when
 * there is no picture at all.
 */
export async function filmPlaylist(recordings: Pick<VodEntry, "id" | "pauses">[]): Promise<string | null> {
  const media = (id: string) => (file: string) => `/api/media/${id}/${file}`;
  const read = (id: string) => minio.readFile(minio.vodPlaylistKey(id));

  if (recordings.length === 1) {
    const manifest = await read(recordings[0].id);
    return manifest && rewriteSegmentUris(markFeedRestarts(manifest), media(recordings[0].id));
  }

  let target = 4;
  const blocks: string[] = [];
  /** A pause the camera never came back from in its own recording: its card goes before the next. */
  let card: string | null = null;
  const add = (id: string, manifest: string | null): boolean => {
    // Restarts are marked within each recording: two may well have the same file names.
    const lines = manifest ? segmentLines(markFeedRestarts(manifest)) : [];
    if (lines.length === 0) return false;
    target = Math.max(target, Number(manifest!.match(/#EXT-X-TARGETDURATION:(\d+)/)?.[1] ?? 0));
    blocks.push(rewriteSegmentUris(lines.join("\n"), media(id)));
    return true;
  };

  for (const r of recordings) {
    const manifest = await read(r.id);
    if (manifest && segmentLines(manifest).length > 0) {
      if (card) add(card.split("/")[0], await minio.readFile(card));
      card = null;
      add(r.id, manifest);
    }
    const pause = endedInPause(r as VodEntry);
    if (pause && blocks.length > 0) card = `${r.id}/pause${pause.n}.m3u8`;
  }
  if (blocks.length === 0) return null;

  return [
    "#EXTM3U",
    "#EXT-X-VERSION:3",
    "#EXT-X-PLAYLIST-TYPE:VOD",
    `#EXT-X-TARGETDURATION:${target}`,
    "#EXT-X-MEDIA-SEQUENCE:0",
    blocks.join("\n#EXT-X-DISCONTINUITY\n"),
    "#EXT-X-ENDLIST",
    "",
  ].join("\n");
}

// ============================
// When each segment was filmed
// ============================

/** A part's checkpointed segments. Throws when storage cannot be asked, so an error is never "no picture". */
async function readTimeline(recording: string, n: number): Promise<TimelineSegment[]> {
  const raw = await minio.readFileIfExists(`${recording}/p${n}.timeline.json`);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return (parsed as TimelineSegment[]).filter((s) => s && typeof s.filename === "string" && s.duration > 0 && Number.isFinite(s.savedAt));
  } catch {
    return [];
  }
}

function ms(iso: string | undefined): number | undefined {
  const at = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(at) ? undefined : at;
}

/**
 * A recording's parts with when each segment was saved, in order: from the
 * stream while it is held in memory, else from its entry in the index.
 */
export async function partsOf(recording: string, entry?: VodEntry): Promise<TimelinePart[]> {
  const meta: StreamMeta | undefined = streamMeta.get(recording);
  const pauses = new Map(((meta?.pauses ?? entry?.pauses) ?? []).map((p) => [p.n, p]));
  const stoppedAt = ms(meta ? meta.stoppedAt : entry?.stoppedAt);
  const lastPause = Math.max(0, ...pauses.keys());
  const count = meta?.partNumber ?? (entry && endedInPause(entry) ? lastPause : lastPause + 1);
  const collector = collectors.get(recording);

  return Promise.all(Array.from({ length: count }, async (_, i): Promise<TimelinePart> => {
    const n = i + 1;
    const pause = pauses.get(n);
    // A part that was followed by another was ended by a pause, also where no type was noted.
    const paused = !!pause || n < count;
    const pausedAt = paused ? ms(pause?.at) ?? null : undefined;
    const segments = collector?.getPartNumber?.() === n
      ? collector.getSegmentTimeline().map(({ filename, duration, savedAt }) => ({ filename, duration, savedAt }))
      : await readTimeline(recording, n);
    return {
      recording,
      n,
      segments,
      startedAt: n === 1 ? ms(meta?.createdAt ?? entry?.createdAt) : ms(pauses.get(n - 1)?.resumedAt),
      ...(paused && { pausedAt }),
      endedAt: paused ? pausedAt ?? segments.at(-1)?.savedAt : stoppedAt,
      pauseCard: n < count,
    };
  }));
}

/** Every part of the film a recording is in, in order, its own included. */
export async function filmParts(recording: string): Promise<TimelinePart[]> {
  const recordings: { id: string; entry?: VodEntry }[] =
    recordingsOfFilm(await minio.readVodIndex(), recording).map((entry) => ({ id: entry.id, entry }));
  if (!recordings.some((r) => r.id === recording)) recordings.push({ id: recording });
  return (await Promise.all(recordings.map((r) => partsOf(r.id, r.entry)))).flat();
}

// ============================
// Finishing a recording
// ============================

/** Recordings being finished in the background, so a deletion can wait for the last file. */
const finishing = new Map<string, Promise<void>>();

/** Recordings whose replay this process has put together. */
const stitched = new Set<string>();

/**
 * Whether the replay is made from the camera's own recording by now (#292). The
 * broadcast's parts must then not be put together over it: a stop that could
 * not be noted is finished again an hour later (finalizeOrphanedVods).
 */
async function isSwapped(id: string, log: FastifyBaseLogger): Promise<boolean> {
  try {
    if ((await minio.readVodIndex()).find((e) => e.id === id)?.localRecording) return true;
    // Its entry is written after the playlist, and may be lost: the playlist says it too.
    return readPlaylist((await minio.readFileIfExists(minio.vodPlaylistKey(id))) ?? "").some((s) => isPhoneSegment(s.file));
  } catch (err) {
    // At the stop there is nothing to write over, and without this there is no
    // replay at all. Later there is one, which is left as it is.
    log.warn(err, `Could not see whether the replay of ${id} is already exchanged`);
    return stitched.has(id);
  }
}

/**
 * Finish a stopped recording in the background: stitch its playlist, work out
 * where picture is missing (#263) and how long it is. Never throws.
 * `after` runs when the gaps are known.
 */
export function finishRecording(id: string, log: FastifyBaseLogger, after?: () => Promise<void>): Promise<void> {
  const run = (async () => {
    const meta = streamMeta.get(id);
    if (meta && meta.partNumber >= 1 && !(await isSwapped(id, log))) {
      await stitchPlaylist(minio, id, buildPartList(meta.completedParts, meta.partNumber)).then(() => { stitched.add(id); }, (err) => {
        log.error(err, `Failed to stitch playlist for ${id}`);
      });
    }
    await noteGaps(id).catch((err) => log.warn(err, `Could not work out where picture is missing in ${id}`));
    await after?.().catch((err) => log.warn(err, `Could not finish everything for ${id}`));
  })().finally(() => {
    if (finishing.get(id) === run) finishing.delete(id);
  });
  finishing.set(id, run);
  return run;
}

/** Wait until none of these recordings is being finished. */
export async function finished(ids: string[]): Promise<void> {
  await Promise.all(ids.map((id) => finishing.get(id)));
}

/**
 * Store where picture is missing in a recording, also between it and the ones
 * before it in its film, and how long its picture is. Until now its length was
 * the time from start to stop, which counts pauses and the quarter of an hour
 * before a camera that vanished is given up.
 */
async function noteGaps(id: string): Promise<void> {
  const recordings = recordingsOfFilm(await minio.readVodIndex(), id);
  const own = recordings.findIndex((r) => r.id === id);
  if (own === -1) return;
  // The one before may have been stopped a moment ago, by this camera starting again
  await Promise.all(recordings.slice(0, own).map((r) => finishing.get(r.id)));

  const parts = await Promise.all(recordings.slice(0, own + 1).map((r) => partsOf(r.id, r)));
  const gaps = findGaps(parts.flat())
    .filter((g) => g.recording === id)
    .map(({ recording: _own, ...gap }) => gap);

  // Its replay is made from the camera's own recording by now: the broadcast's
  // timeline no longer says what is in it (#292).
  if (recordings[own].localRecording) return;

  const mine = parts[own];
  const picture = mine.flatMap((p) => p.segments);
  // Alone and without picture, a recording keeps its clock time, as before
  if (picture.length > 0 || own > 0) {
    const cards = picture.length > 0 ? mine.filter((p) => p.pauseCard).length : 0;
    const seconds = picture.reduce((sum, s) => sum + s.duration, 0) + cards * PAUSE_CARD_SECONDS;
    await minio.updateVodEntry(id, { durationSeconds: Math.round(seconds), gaps: gaps.length > 0 ? gaps : undefined });
  }
  for (let i = 0; i < own; i++) {
    const r = recordings[i];
    if (r.durationSeconds && !r.localRecording && parts[i].every((p) => p.segments.length === 0)) {
      await minio.updateVodEntry(r.id, { durationSeconds: 0 });
    }
  }
}
