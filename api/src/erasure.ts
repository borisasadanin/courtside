/**
 * Removing recordings for good: a whole match, or one highlight clip.
 *
 * A match's clips live apart from it, under clips/<streamId>/ and in the clips
 * index, and a shared clip opens without the PIN.  So deleting a match deletes
 * its clips too, or a clip of it would stay watchable after the match was
 * removed.  Deleting a clip ends its shared link at once.
 *
 * A match's cover frame and live picture (ABL-045) are stored with its video,
 * under <streamId>/, so they go with the video's files.  Its other cover is a
 * clip's thumbnail, which goes with the clip.  What a camera has uploaded of
 * the match afterwards (recordings.ts) goes too.
 *
 * The index entry goes first: once it is gone, nothing serves the clip, even if
 * removing its files then fails.  Deleting again finishes the job.
 *
 * A phone may send a press or a whole match long after it was filmed, so what
 * is deleted is marked first (deleted-marks.ts): nothing that arrives later can
 * bring it back, and the marking failing stops the deletion, which can then be
 * made again.
 *
 * Every deletion is noted in a deletion log, so a club can show that a request
 * to delete was carried out.  The log names the match, never the person who
 * asked, and for a clip not even its label: a label like "Ella's three" is
 * exactly what the request was about.
 */
import { clipsByStream, deletedMarks, matches, minio, pendingClips, recordings, streamMeta } from "./state.js";
import { forgetLivePicture } from "./match-images.js";
import type { MinioClient } from "./minio.js";
import type { HighlightClip } from "./types.js";
import { ografHistoryKey } from "./ograf-history.js";
import { ografAuthorityKey } from "./ograf-authority.js";

export interface Erased {
  /** False when there was nothing by that id to delete. */
  found: boolean;
  clips: HighlightClip[];
  files: number;
}

/** Delete a match, its files and every clip made from it. */
export async function deleteMatch(minio: MinioClient, streamId: string): Promise<Erased> {
  const clips = await minio.removeClipEntries((c) => c.streamId === streamId);
  clipsByStream.delete(streamId);
  forgetLivePicture(streamId);
  // A stream that just ended is still held for its card, and would keep the match as played
  if (streamMeta.get(streamId)?.stoppedAt) streamMeta.delete(streamId);

  let files = await minio.deletePrefix(`clips/${streamId}/`);
  files += await minio.deleteVodFiles(streamId);

  const removed = await minio.removeVodEntry(streamId);
  return { found: removed || clips.length > 0 || files > 0, clips, files };
}

/**
 * Delete a film: every recording in it, with the clips made from them, the
 * highlights still waiting for their picture (#266) and what a camera has
 * uploaded of it (#295).
 */
export async function deleteFilm(minio: MinioClient, recordingIds: string[]): Promise<Erased> {
  await deletedMarks.mark("stream", recordingIds);
  const gone = new Set(recordingIds);
  // Nothing more of it is put up, so viewers must not be told to wait for it (#300).
  for (const { id, matchId, cameraId } of await minio.readVodIndex()) {
    if (!gone.has(id) || !matchId) continue;
    const by = cameraId && !cameraId.startsWith("app:") ? `device:${cameraId}` : undefined;
    await matches.recordingOnlyOver(matchId, by).catch((err) => console.warn("Could not take back that a deleted match comes later:", err));
  }
  await pendingClips.remove((c) => gone.has(c.streamId));
  // Before the recordings, so that nothing more is made from it while they go
  await recordings.matchDeleted(recordingIds);

  const all: Erased = { found: false, clips: [], files: 0 };
  // The first recording goes last: while it is left the film is still listed, so a failure can be tried again
  for (const id of [...recordingIds].reverse()) {
    const one = await deleteMatch(minio, id);
    all.found ||= one.found;
    all.clips.push(...one.clips);
    all.files += one.files;
  }
  return all;
}

/**
 * Remove a match from the schedule. Only one without recordings can be removed,
 * but a camera may have one that has not arrived yet (#298): it is answered
 * `deleted`, and the match does not come back with it.
 */
export async function removeScheduledMatch(matchId: string): Promise<void> {
  await matches.remove(matchId, async () => {
    await minio.deleteObject(ografHistoryKey(matchId));
    await minio.deleteObject(ografAuthorityKey(matchId));
    await deletedMarks.mark("match", [matchId]);
  });
  // What is missed here is found when the recording is asked about, worked on or cleaned.
  await recordings.matchRemoved(matchId).catch((err) => console.warn("Could not delete what cameras have uploaded of a removed match:", err));
}

/** Delete one clip. Its match, and the segments the match plays from, stay. */
export async function deleteClip(minio: MinioClient, clipId: string): Promise<Erased> {
  const presses = (await minio.readClipsIndex()).filter((c) => c.id === clipId && c.clientId).map((c) => c.clientId!);
  await deletedMarks.mark("clip", presses);
  const clips = await minio.removeClipEntries((c) => c.id === clipId);
  if (clips.length === 0) return { found: false, clips, files: 0 };

  let files = 0;
  for (const clip of clips) {
    const live = clipsByStream.get(clip.streamId);
    if (live) clipsByStream.set(clip.streamId, live.filter((c) => c.id !== clip.id));
    // The manifest, MP4 and thumbnail: clips/<streamId>/<clipId>.{m3u8,mp4,jpg}
    files += await minio.deletePrefix(`clips/${clip.streamId}/${clip.id}.`);
  }
  return { found: true, clips, files };
}

/**
 * Clips whose match is gone.  Earlier versions deleted a match without its
 * clips; those clips are still listed and still open from a shared link, so
 * the admin view offers them for deletion.
 */
export function orphanClips(clips: HighlightClip[], matchIds: Set<string>, live: Set<string>): HighlightClip[] {
  return clips.filter((c) => !matchIds.has(c.streamId) && !live.has(c.streamId));
}

// --- Deletion log ---

export const DELETION_LOG_KEY = "config/deletion-log.json";

export interface DeletionLogEntry {
  at: string;
  /** guest-clip and guest-space: the opponent's highlights (#48). */
  what: "match" | "clip" | "guest-clip" | "guest-space";
  id: string;
  /** The match's title, for a clip the title of the match it came from. */
  match?: string;
  /** Asked for by someone in the recording, rather than the club's own tidying. */
  onRequest: boolean;
  /** Files removed from storage. */
  files: number;
  /** Clips removed with a match or a guest space. */
  clips?: number;
  /** Why it went: "retention" for a guest space deleted after its 14 days (#52). */
  reason?: "retention";
}

type LogStorage = Pick<MinioClient, "readFileIfExists" | "uploadBuffer">;

let writing: Promise<unknown> = Promise.resolve();

export async function readDeletionLog(storage: LogStorage): Promise<DeletionLogEntry[]> {
  const raw = await storage.readFileIfExists(DELETION_LOG_KEY);
  return raw ? (JSON.parse(raw) as DeletionLogEntry[]) : [];
}

/** Append one entry. Writes are serialised so two deletions cannot drop each other. */
export function logDeletion(storage: LogStorage, entry: Omit<DeletionLogEntry, "at">): Promise<void> {
  const next = writing.then(async () => {
    const log = await readDeletionLog(storage);
    log.push({ at: new Date().toISOString(), ...entry });
    await storage.uploadBuffer(DELETION_LOG_KEY, JSON.stringify(log, null, 2), "application/json");
  });
  writing = next.catch(() => {});
  return next;
}
