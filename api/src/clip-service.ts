/**
 * Clip Service — extracts highlight clips from live HLS segments.
 *
 * Creates a mini HLS VOD playlist referencing existing .ts segments
 * already stored in MinIO by the SegmentCollector. No transcoding needed.
 *
 * A press from an older camera app is cut from the newest segments, which is
 * right only when it arrives at once. A press with an id of its own is cut
 * where it was pressed, however late it arrives: see segmentsAt() and
 * late-clips.ts (#267).
 */
import crypto from "node:crypto";
import type { SegmentCollector } from "./segment-collector.js";
import type { MinioClient } from "./minio.js";
import type { HighlightClip } from "./types.js";
import type { FastifyBaseLogger } from "fastify";
import { convertSegmentsToMp4, extractThumbnail } from "./mp4-converter.js";
import { holesIn, segmentName, type TimelinePart, type TimelineSegment } from "./gaps.js";
import { guestMp4Key, guestThumbnailKey, type GuestClip } from "./guest-spaces.js";

/** How many seconds of video to include in a clip.
 * With ~2s segments this gives us 4 segments = ~8s (≈5s before + 2s after the action).
 */
const CLIP_DURATION_SECONDS = 8;

/** Max time to wait for pipeline to deliver segments (ms) */
export const MAX_WAIT_MS = 15_000;

/** Poll interval while waiting for segments (ms) */
export const WAIT_POLL_MS = 2_000;

/** A clip ends with the first segment saved this long after the press (ms). */
const AFTER_PRESS_MS = 2_000;

/**
 * What is always lost when filming is ended on purpose: the segment that was
 * being made and the one on its way. A press in it gets the last picture.
 */
const LOST_AT_STOP_MS = 6_000;

/** A part that began this long after the press, at most, can still show it: the stream's own delay. */
const LATE_START_MS = 8_000;

/**
 * The segments a clip pressed at `buttonPressTimestamp` is made of: waits for
 * the pipeline to deliver the moment, then takes the last CLIP_DURATION_SECONDS.
 */
async function selectSegments(
  collector: SegmentCollector,
  buttonPressTimestamp: number,
  logger: FastifyBaseLogger,
): Promise<ClipSegment[]> {
  // Wait for pipeline to deliver segments close to the button press time
  let timeline = collector.getSegmentTimeline();
  const waitStart = Date.now();

  while (Date.now() - waitStart < MAX_WAIT_MS) {
    timeline = collector.getSegmentTimeline();
    if (timeline.length === 0) {
      await sleep(WAIT_POLL_MS);
      continue;
    }

    const newest = timeline[timeline.length - 1];
    // Wait until we have a segment saved AFTER the button press,
    // so the clip includes ~1 segment of "aftermath" (the goal celebration etc.)
    if (newest.savedAt >= buttonPressTimestamp + AFTER_PRESS_MS) {
      break;
    }

    logger.info(
      `Waiting for pipeline: newest segment at ${newest.savedAt}, button press at ${buttonPressTimestamp}`,
    );
    await sleep(WAIT_POLL_MS);
  }

  // Re-fetch timeline after waiting
  timeline = collector.getSegmentTimeline();

  if (timeline.length === 0) {
    throw new Error("No segments available for clipping");
  }

  // Take the last N seconds of available segments.
  // After the pipeline wait above, the newest segments correspond to
  // roughly the moment the button was pressed (accounting for pipeline latency).
  // We simply walk backwards from the end of the timeline.
  const cutIndex = timeline.length - 1;
  const clipSegments = clipEndingAt(timeline, cutIndex);

  if (clipSegments.length === 0) {
    throw new Error("No segments found for the requested time range");
  }

  return clipSegments;
}

/** A segment with where it is stored. */
export type ClipSegment = ReturnType<SegmentCollector["getSegmentTimeline"]>[number];

/** The CLIP_DURATION_SECONDS up to and including a segment, fewer where the picture begins. */
function clipEndingAt<T extends { duration: number }>(segments: T[], end: number): T[] {
  let total = 0;
  let start = end;
  for (let i = end; i >= 0; i--) {
    total += segments[i].duration;
    start = i;
    if (total >= CLIP_DURATION_SECONDS) break;
  }
  return segments.slice(start, end + 1);
}

/** Whether two segments are numbered one after the other by the same ffmpeg run. */
function numberedInOrder(a: TimelineSegment, b: TimelineSegment): boolean {
  const split = (name: string) => name.match(/^(.*?)(\d+)(\.\w+)$/);
  const [x, y] = [split(a.filename), split(b.filename)];
  return !!x && !!y && x[1] === y[1] && Number(y[2]) === Number(x[2]) + 1;
}

/** Picture without a break in it, and how long after its last segment a press still belongs to it. */
interface Stretch {
  recording: string;
  segments: ClipSegment[];
  lostAfterMs: number;
  /** False while more segments are coming. */
  closed: boolean;
}

function stretchesOf(parts: TimelinePart[]): Stretch[] {
  const stretches: Stretch[] = [];
  for (const part of parts) {
    const { segments } = part;
    if (segments.length === 0) continue;
    const cuts = holesIn(segments)
      .map((h) => h.index)
      // At the live end a segment may only be late, with the ones that show it still on their way
      .filter((i) => segments.length - i > 3 || !numberedInOrder(segments[i - 1], segments[i]));
    const stored = segments.map((s) => ({ ...s, key: `${part.recording}/${segmentName(part, s)}` }));
    [0, ...cuts].forEach((from, i) => {
      const last = i === cuts.length;
      const stretch = stored.slice(from, cuts[i]);
      const savedAt = stretch[stretch.length - 1].savedAt;
      // Ended on purpose, or the camera was gone long before someone said so
      const onPurpose = last && part.endedAt !== undefined && part.endedAt - savedAt < LOST_AT_STOP_MS + 4_000;
      stretches.push({
        recording: part.recording,
        segments: stretch,
        lostAfterMs: onPurpose ? LOST_AT_STOP_MS : 0,
        closed: !last || part.endedAt !== undefined,
      });
    });
  }
  return stretches;
}

/**
 * The segments that show a press, or null when there is no picture from then:
 * up to the first one saved AFTER_PRESS_MS after it, never across a gap or a
 * pause (#267). The same answer whether it is asked for at once or an hour
 * later, so a press that arrives late gives the clip it would have given.
 */
export function segmentsAt(parts: TimelinePart[], pressedAt: number): { recording: string; segments: ClipSegment[] } | null {
  for (const { recording, segments, lostAfterMs, closed } of stretchesOf(parts)) {
    const end = segments.findIndex((s) => s.savedAt >= pressedAt + AFTER_PRESS_MS);
    if (end > 0) return { recording, segments: clipEndingAt(segments, end) };
    if (end === 0) {
      const [first] = segments;
      const began = first.savedAt - first.duration * 1000;
      return began <= pressedAt + LATE_START_MS ? { recording, segments: [first] } : null;
    }
    const last = segments.length - 1;
    if (closed && segments[last].savedAt + lostAfterMs >= pressedAt) {
      return { recording, segments: clipEndingAt(segments, last) };
    }
  }
  return null;
}

/** What a clip keeps about the press it was made from. */
export interface ClipPress {
  label?: string;
  /** The press's own id (#267). */
  clientId?: string;
  /** When it was pressed (ms since epoch). */
  pressedAt?: number;
}

/**
 * What a press with an id leaves on its clip. The clip is dated by the press,
 * so one that arrived an hour late still comes in the right order everywhere.
 */
function pressFields({ clientId, pressedAt }: ClipPress): { createdAt: string; clientId?: string; pressedAt?: string } {
  if (!clientId || pressedAt === undefined) return { createdAt: new Date().toISOString() };
  const at = new Date(pressedAt).toISOString();
  return { createdAt: at, clientId, pressedAt: at };
}

export async function createClip(
  collector: SegmentCollector,
  buttonPressTimestamp: number,
  minio: MinioClient,
  logger: FastifyBaseLogger,
  label?: string,
): Promise<HighlightClip> {
  const clipSegments = await selectSegments(collector, buttonPressTimestamp, logger);
  return buildClip(collector.getStreamId(), clipSegments, minio, logger, { label });
}

/** Make a highlight of these segments of a recording. The caller puts it in the index. */
export async function buildClip(
  streamId: string,
  clipSegments: ClipSegment[],
  minio: MinioClient,
  logger: FastifyBaseLogger,
  press: ClipPress = {},
): Promise<HighlightClip> {

  // Build mini HLS VOD manifest with absolute URLs
  // 16 hex characters, not 8: for a shared clip the id *is* the capability,
  // so it has to be unguessable rather than merely unique.
  const clipId = crypto.randomBytes(8).toString("hex");
  const maxDuration = Math.ceil(Math.max(...clipSegments.map((s) => s.duration)));
  const actualDuration = clipSegments.reduce((sum, s) => sum + s.duration, 0);

  const manifestLines = [
    "#EXTM3U",
    "#EXT-X-VERSION:3",
    "#EXT-X-PLAYLIST-TYPE:VOD",
    `#EXT-X-TARGETDURATION:${maxDuration}`,
    "#EXT-X-MEDIA-SEQUENCE:0",
  ];

  for (const seg of clipSegments) {
    manifestLines.push(`#EXTINF:${seg.duration.toFixed(6)},`);
    // Bare filename. The clip playlist route rewrites these to media URLs when
    // it serves the manifest, so the stored form stays independent of routing.
    manifestLines.push(seg.key.split("/").pop() as string);
  }

  manifestLines.push("#EXT-X-ENDLIST");

  const manifest = manifestLines.join("\n") + "\n";
  const manifestKey = minio.clipManifestKey(streamId, clipId);
  await minio.uploadBuffer(manifestKey, manifest, "application/vnd.apple.mpegurl");

  const hlsUrl = `/api/clips/${clipId}/playlist.m3u8`;
  logger.info(
    `Created clip ${clipId} for ${streamId}: ${clipSegments.length} segments, ${actualDuration.toFixed(1)}s`,
  );

  // Generate MP4 + thumbnail (best-effort — clip works without them via HLS)
  let mp4Url: string | undefined;
  let thumbnailUrl: string | undefined;
  try {
    const segmentBuffers = await Promise.all(
      clipSegments.map(async (seg) => ({
        key: seg.key,
        data: await minio.downloadBuffer(seg.key),
      })),
    );
    const mp4Buffer = await convertSegmentsToMp4(segmentBuffers);
    const mp4Key = minio.clipMp4Key(streamId, clipId);
    await minio.uploadBuffer(mp4Key, mp4Buffer, "video/mp4");
    mp4Url = `/api/clips/${clipId}/media/${clipId}.mp4`;
    logger.info(`Created MP4 for clip ${clipId} (${mp4Buffer.length} bytes)`);

    // Extract thumbnail (2 seconds before end — near the goal/action)
    try {
      const thumbBuffer = await extractThumbnail(mp4Buffer, 2);
      const thumbKey = minio.clipThumbnailKey(streamId, clipId);
      await minio.uploadBuffer(thumbKey, thumbBuffer, "image/jpeg");
      thumbnailUrl = `/api/clips/${clipId}/media/${clipId}.jpg`;
      logger.info(`Created thumbnail for clip ${clipId} (${thumbBuffer.length} bytes)`);
    } catch (thumbErr) {
      logger.warn(thumbErr, `Failed to create thumbnail for clip ${clipId}`);
    }
  } catch (err) {
    logger.warn(err, `Failed to create MP4 for clip ${clipId} — HLS-only`);
  }

  return {
    id: clipId,
    streamId,
    hlsUrl,
    mp4Url,
    thumbnailUrl,
    durationSeconds: Math.round(actualDuration * 10) / 10,
    ...pressFields(press),
    label: press.label,
    // The recording names its segments like the clip manifest does, so the
    // replay can find the exact moment the clip starts.
    startSegment: clipSegments[0].key.split("/").pop(),
  };
}

/**
 * A highlight for the opponent (#50): an MP4 and a thumbnail under
 * guest/<spaceId>/, nothing that points into the recording, so it survives the
 * recording being deleted.  The MP4 is the clip, so it must exist: one retry,
 * then the clip fails rather than being saved without video.
 */
export async function createGuestClip(
  collector: SegmentCollector,
  buttonPressTimestamp: number,
  minio: MinioClient,
  logger: FastifyBaseLogger,
  spaceId: string,
  label?: string,
): Promise<GuestClip> {
  const clipSegments = await selectSegments(collector, buttonPressTimestamp, logger);
  return buildGuestClip(clipSegments, minio, logger, spaceId, { label });
}

/** Make the opponent's highlight of these segments. The caller adds it to the space. */
export async function buildGuestClip(
  clipSegments: ClipSegment[],
  minio: MinioClient,
  logger: FastifyBaseLogger,
  spaceId: string,
  press: ClipPress = {},
): Promise<GuestClip> {
  const clipId = crypto.randomBytes(8).toString("hex");
  const actualDuration = clipSegments.reduce((sum, s) => sum + s.duration, 0);

  const segmentBuffers = await Promise.all(
    clipSegments.map(async (seg) => ({ key: seg.key, data: await minio.downloadBuffer(seg.key) })),
  );

  let mp4Buffer: Buffer;
  try {
    mp4Buffer = await convertSegmentsToMp4(segmentBuffers);
  } catch (err) {
    logger.warn(err, `MP4 for guest clip ${clipId} failed, trying once more`);
    mp4Buffer = await convertSegmentsToMp4(segmentBuffers);
  }
  await minio.uploadBuffer(guestMp4Key(spaceId, clipId), mp4Buffer, "video/mp4");

  let thumbnailUrl: string | undefined;
  try {
    const thumb = await extractThumbnail(mp4Buffer, 2);
    await minio.uploadBuffer(guestThumbnailKey(spaceId, clipId), thumb, "image/jpeg");
    thumbnailUrl = `/api/guest/clips/${clipId}/media/${clipId}.jpg`;
  } catch (err) {
    logger.warn(err, `Failed to create thumbnail for guest clip ${clipId}`);
  }

  logger.info(`Created guest clip ${clipId} in space ${spaceId}: ${clipSegments.length} segments`);
  return {
    id: clipId,
    mp4Url: `/api/guest/clips/${clipId}/media/${clipId}.mp4`,
    thumbnailUrl,
    durationSeconds: Math.round(actualDuration * 10) / 10,
    ...pressFields(press),
    label: press.label,
  };
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
