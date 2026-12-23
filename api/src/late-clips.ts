/**
 * Star presses with an id of their own (#267).
 *
 * The camera keeps a press it cannot send and sends it when the network is
 * back, which may be after the match. So a press is cut where it was pressed,
 * not where the stream is now, and the same press never makes two clips
 * however many times it is sent. One with no picture from its moment is kept
 * as pending, where viewers never see it, until the picture turns up.
 *
 * One press is handled at a time per id (pressLock). Whatever else makes a
 * clip from a press, like the local recording, must take the same lock.
 */
import type { FastifyBaseLogger } from "fastify";
import { clipsByStream, collectors, deletedMarks, guestSpaces, minio, pendingClips, streamMeta } from "./state.js";
import { MAX_WAIT_MS, WAIT_POLL_MS, buildClip, buildGuestClip, segmentsAt, sleep, type ClipSegment } from "./clip-service.js";
import { filmParts, filmRecordingIds, partsOf } from "./films.js";
import { GUEST_RETENTION_MS, type GuestClip, type GuestMatchInfo, type GuestSpace } from "./guest-spaces.js";
import { defaultAwayTeam, defaultHomeTeam } from "./club-config.js";
import type { PendingClip } from "./pending-clips.js";
import type { HighlightClip, VodEntry } from "./types.js";
import { isPrivateStream } from "./viewer-app/privacy.js";

/** Two presses closer than this are one highlight. Counted between presses, not arrivals. */
export const MIN_PRESS_INTERVAL_MS = 5_000;

/** How often the pending highlights of a live stream are tried again. */
const RETRY_EVERY_MS = 15_000;

/** A press's id as a camera makes them: a UUID, or anything else that is safe to keep. */
const CLIENT_ID = /^[A-Za-z0-9_-]{8,64}$/;

export function isClientId(value: unknown): value is string {
  return typeof value === "string" && CLIENT_ID.test(value);
}

export interface Press {
  clientId: string;
  streamId: string;
  team: "own" | "opponent";
  label?: string;
  /** ms since epoch. */
  pressedAt: number;
}

export type PressOutcome =
  /** `again`: the press already had its clip. */
  | { status: "clip"; clip: object; again: boolean }
  /** pending: kept, no picture yet. gone: deleted since. too_fast: too close to another press. */
  | { status: "pending" | "gone" | "unknown_stream" | "too_fast" };

// --- What the camera is answered ---

export function ownClipAnswer(clip: HighlightClip): object {
  return { ...clip, team: "own" };
}

/**
 * The camera only needs to know where it went; the code is for admin.
 * streamId and hlsUrl are there for camera 1.5.0, which requires them in every
 * clip answer and otherwise reports a saved clip as failed. A guest clip has
 * no HLS playlist, so hlsUrl names its MP4.
 */
export function guestClipAnswer(streamId: string, space: GuestSpace, clip: GuestClip): object {
  return { ...clip, streamId, hlsUrl: clip.mp4Url, team: "opponent", guestSpaceId: space.id, teamName: space.awayTeam };
}

/** What a guest space needs to know about the match a stream is of. */
export async function guestMatchOf(streamId: string): Promise<GuestMatchInfo> {
  const vod = (await minio.readVodIndex().catch((): VodEntry[] => [])).find((v) => v.id === streamId);
  const meta = streamMeta.get(streamId);
  return {
    streamId,
    matchId: meta?.matchId ?? vod?.matchId,
    homeTeam: vod?.homeTeam || meta?.homeTeam || defaultHomeTeam,
    awayTeam: vod?.awayTeam || meta?.awayTeam || defaultAwayTeam,
    venue: vod?.location || undefined,
    matchDate: vod?.matchDate || meta?.createdAt || new Date().toISOString(),
    endedAt: meta ? meta.stoppedAt : vod?.stoppedAt,
  };
}

// --- One press at a time ---

const inFlight = new Map<string, Promise<unknown>>();

/** Run `fn` when nothing else is being done with this press. */
export async function pressLock<T>(clientId: string, fn: () => Promise<T>): Promise<T> {
  const before = inFlight.get(clientId);
  const run = (async () => {
    await before?.catch(() => {});
    return fn();
  })();
  inFlight.set(clientId, run);
  try {
    return await run;
  } finally {
    if (inFlight.get(clientId) === run) inFlight.delete(clientId);
  }
}

/** Presses being handled, per stream and in the order they came, before they are stored anywhere. */
const beingHandled = new Map<string, { clientId: string; at: number }[]>();

/** The clip a press has already become, the club's or the opponent's. */
async function clipOf(clientId: string): Promise<object | null> {
  const own = (await minio.readClipsIndex()).find((c) => c.clientId === clientId);
  if (own) return ownClipAnswer(own);
  const guest = await guestSpaces.findPress(clientId);
  return guest ? guestClipAnswer(guest.clip.streamId ?? guest.space.streamIds[0], guest.space, guest.clip) : null;
}

/** Whether the press's clip or match has been deleted, or the guest space it would be in has had its time. */
async function isGone({ clientId, streamId, team }: Press): Promise<boolean> {
  const on = streamMeta.has(streamId) && !streamMeta.get(streamId)!.stoppedAt;
  try {
    if (await deletedMarks.has("clip", clientId)) return true;
    if (await deletedMarks.has("stream", streamId)) return true;
  } catch (err) {
    // A match being filmed has not been deleted; about any other, better to ask again than to guess.
    if (!on) throw err;
    return false;
  }
  if (on || team === "own") return false;
  const { endedAt } = await guestMatchOf(streamId);
  return !!endedAt && Date.now() - Date.parse(endedAt) > GUEST_RETENTION_MS;
}

async function isKnown(streamId: string): Promise<boolean> {
  return streamMeta.has(streamId) || (await minio.readVodIndex()).some((v) => v.id === streamId);
}

/** Whether another press of the stream is closer than MIN_PRESS_INTERVAL_MS. */
async function tooClose(press: Press): Promise<boolean> {
  const { clientId, streamId, pressedAt } = press;
  const handled = beingHandled.get(streamId) ?? [];
  // Only those before it in line, or two that arrive together would both be turned away
  const others = handled.slice(0, handled.findIndex((p) => p.clientId === clientId));
  const [clips, spaces, pending] = await Promise.all([
    minio.readClipsIndex(),
    guestSpaces.list(),
    pendingClips.forStreams([streamId]),
  ]);
  const stored = [...clips, ...spaces.flatMap((s) => s.clips), ...pending].filter((c) => c.streamId === streamId && c.pressedAt);
  for (const c of stored) if (c.clientId && c.clientId !== clientId) others.push({ clientId: c.clientId, at: Date.parse(c.pressedAt!) });
  return others.some((p) => Math.abs(p.at - pressedAt) < MIN_PRESS_INTERVAL_MS);
}

// --- Cutting ---

/** The picture of a press, as far as it has come. */
async function findPicture({ streamId, pressedAt }: Press): Promise<ReturnType<typeof segmentsAt>> {
  const collector = collectors.get(streamId);
  const first = collector?.getSegmentTimeline()[0];
  // Nearly every press: well into the part that is being filmed, so nothing needs to be read
  if (collector && first && first.savedAt + 2 * MIN_PRESS_INTERVAL_MS < pressedAt) {
    return segmentsAt([{
      recording: streamId, n: collector.getPartNumber(), segments: collector.getSegmentTimeline(), pauseCard: false,
    }], pressedAt);
  }
  const parts = await filmParts(streamId).catch((err) => {
    if (streamMeta.has(streamId)) return partsOf(streamId);
    throw err;
  });
  return segmentsAt(parts, pressedAt);
}

/** Cut the press's clip, or null when there is no picture from then. `wait`: for a stream that may be about to deliver it. */
async function cut(press: Press, log: FastifyBaseLogger, wait: boolean): Promise<PressOutcome | null> {
  const giveUpAt = Math.min(Date.now(), press.pressedAt + WAIT_POLL_MS) + MAX_WAIT_MS;
  for (;;) {
    const picture = await findPicture(press);
    if (picture) return build(press, picture.recording, picture.segments, log);
    if (!wait || !collectors.has(press.streamId) || Date.now() >= giveUpAt) return null;
    await sleep(WAIT_POLL_MS);
  }
}

async function build(press: Press, recording: string, segments: ClipSegment[], log: FastifyBaseLogger): Promise<PressOutcome> {
  if (press.team === "opponent") {
    const match = await guestMatchOf(recording);
    const spaceId = await guestSpaces.spaceIdFor(recording, match.matchId);
    const clip = { ...(await buildGuestClip(segments, minio, log, spaceId, press)), streamId: recording };
    if (await isGone(press)) {
      await minio.deletePrefix(`guest/${spaceId}/${clip.id}.`);
      return { status: "gone" };
    }
    const space = await guestSpaces.addClip(match, spaceId, clip);
    return { status: "clip", clip: guestClipAnswer(recording, space, clip), again: false };
  }

  const clip = await buildClip(recording, segments, minio, log, press);
  // Deleted while it was being made: it must not outlive its match
  if (await isGone(press)) {
    await minio.deletePrefix(`clips/${recording}/${clip.id}.`);
    return { status: "gone" };
  }
  await minio.addClipEntry(clip);
  if (streamMeta.has(recording)) clipsByStream.set(recording, [...(clipsByStream.get(recording) ?? []), clip]);
  return { status: "clip", clip: ownClipAnswer(clip), again: false };
}

/** Handle a press from the camera. Throws when storage fails: the camera then keeps it and tries again. */
export function handlePress(press: Press, log: FastifyBaseLogger): Promise<PressOutcome> {
  const line = beingHandled.get(press.streamId) ?? [];
  beingHandled.set(press.streamId, line);
  const entry = { clientId: press.clientId, at: press.pressedAt };
  line.push(entry);

  return pressLock(press.clientId, async (): Promise<PressOutcome> => {
    if (await isGone(press)) return { status: "gone" };
    const already = await clipOf(press.clientId);
    if (already) return { status: "clip", clip: already, again: true };
    if (!(await isKnown(press.streamId))) return { status: "unknown_stream" };
    if (await tooClose(press)) return { status: "too_fast" };

    const outcome = await cut(press, log, true);
    if (outcome) {
      await pendingClips.remove((c) => c.clientId === press.clientId);
      return outcome;
    }
    await pendingClips.add({
      clientId: press.clientId,
      streamId: press.streamId,
      team: press.team,
      ...(press.label !== undefined && { label: press.label }),
      pressedAt: new Date(press.pressedAt).toISOString(),
      createdAt: new Date().toISOString(),
    });
    waiting.add(press.streamId);
    log.info(`Highlight ${press.clientId} for ${press.streamId} is waiting for its picture`);
    return { status: "pending" };
  }).finally(() => {
    line.splice(line.indexOf(entry), 1);
    if (line.length === 0 && beingHandled.get(press.streamId) === line) beingHandled.delete(press.streamId);
  });
}

// --- Pending highlights ---

/** Streams known to have pending highlights, so the others cost nothing. */
const waiting = new Set<string>();

async function retry(pending: PendingClip, log: FastifyBaseLogger): Promise<void> {
  const { clientId, streamId, team, label, pressedAt } = pending;
  const press: Press = { clientId, streamId, team, label, pressedAt: Date.parse(pressedAt) };
  await pressLock(clientId, async () => {
    // Resolved while this one waited for its turn
    if (!(await pendingClips.find(clientId))) return;
    // Its team is only shown live now
    if (await isPrivateStream(streamId)) {
      await pendingClips.remove((c) => c.clientId === clientId);
      return;
    }
    const done = (await isGone(press)) || (await clipOf(clientId)) || (await cut(press, log, false));
    if (!done) return;
    await pendingClips.remove((c) => c.clientId === clientId);
    log.info(`Pending highlight ${clientId} for ${streamId} is done`);
  });
}

async function retryAll(list: PendingClip[], log: FastifyBaseLogger): Promise<void> {
  for (const pending of list) {
    await retry(pending, log).catch((err) => log.warn(err, `Could not make pending highlight ${pending.clientId}`));
  }
}

/** A recording has stopped, so all its picture is in: make what can be made of its film's pending highlights. */
export async function resolvePendingOf(streamId: string, log: FastifyBaseLogger): Promise<void> {
  await retryAll(await pendingClips.forStreams(await filmRecordingIds(streamId)), log);
  waiting.delete(streamId);
}

/** Try the live streams' pending highlights again: the stream may have been late rather than gone. */
export async function retryLivePending(log: FastifyBaseLogger): Promise<void> {
  const live = [...waiting].filter((id) => collectors.has(id));
  if (live.length === 0) return;
  const list = await pendingClips.forStreams(live);
  for (const id of live) if (!list.some((c) => c.streamId === id)) waiting.delete(id);
  await retryAll(list, log);
}

/** At start-up: find out what was pending, then keep trying while streams are live. */
export function startPendingClips(log: FastifyBaseLogger): void {
  pendingClips.list()
    .then((all) => all.forEach((c) => waiting.add(c.streamId)))
    .catch((err) => log.warn(err, "Could not read the pending highlights"));
  let busy = false;
  setInterval(() => {
    if (busy) return;
    busy = true;
    retryLivePending(log)
      .catch((err) => log.warn(err, "Could not try the pending highlights again"))
      .finally(() => { busy = false; });
  }, RETRY_EVERY_MS).unref();
}
