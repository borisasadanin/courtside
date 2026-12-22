/**
 * Stream CRUD routes: create, list, get, delete streams.
 * Also includes viewer heartbeat and auto-cleanup.
 */
import type { FastifyBaseLogger, FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { config } from "../config.js";
import { broadcasterOf, requireBroadcasterAuth, requireViewerAuth, requireViewerOrBroadcasterAuth } from "../auth.js";
import { streamMeta, restreamer, minio, oscManager, collectors, clipsByStream, guestSpaces, sponsorStats, graphicsSettings, teams, PAUSE_TYPES } from "../state.js";
import type { PauseType, StreamMeta } from "../state.js";
import { SegmentCollector } from "../segment-collector.js";
import { getViewerCount, isValidViewerId, registerViewer, removeViewer, viewers } from "../viewer-tracking.js";
import { determineStreamStatus } from "../stream-status.js";
import { uploadPauseSegments } from "../pause-segments.js";
import { CHAIN_WINDOW_MS, filmKey, finishRecording, recordingsOfFilm } from "../films.js";
import { resolvePendingOf } from "../late-clips.js";
import type { CreateStreamBody, StreamInfo, StreamPublicInfo, VodEntry } from "../types.js";
import { periodBreakNumber, slotForPeriodBreak } from "../sponsors.js";
import { streamStartedBy } from "../broadcast-state.js";
import { clubManifest, defaultHomeTeam, defaultAwayTeam } from "../club-config.js";
import { saveStreamMetaSoon } from "../stream-meta-store.js";
import { forgetLivePicture, recordingStopped, withLivePictures } from "../match-images.js";
import { matches } from "../state.js";
import { clubDate, type MatchSummary } from "../matches.js";
import { saveConfirmedStopGraphic } from "./ograf-camera-routes.js";
import { checkedTheme, firstGraphics, resolveGraphics, savedGraphics, THEMES, GRAPHIC_VERSION } from "../graphics.js";

/** DVR playlist URL for a stream (relative path — frontend prepends API base). */
function dvrUrl(id: string): string {
  return `/api/streams/${id}/dvr.m3u8`;
}

/**
 * Match fields for the public API: the match in the schedule, the current
 * period, and the pause type while paused.
 */
function matchInfo(meta: StreamMeta | undefined, status: StreamPublicInfo["status"]): Pick<StreamPublicInfo, "pauseType" | "period" | "sponsorSurface" | "matchId" | "homeTeam" | "awayTeam"> {
  if (!meta) return {};
  const info: Pick<StreamPublicInfo, "pauseType" | "period" | "sponsorSurface" | "matchId" | "homeTeam" | "awayTeam"> = { ...ofMatch(meta), period: meta.periodNumber };
  if (status === "paused") {
    info.pauseType = meta.pauseType ?? "period";
    if (info.pauseType === "period") info.sponsorSurface = slotForPeriodBreak(periodBreakNumber(meta.pauses)) ?? undefined;
  }
  return info;
}

/**
 * The stream's match id, when it has one (ABL-048), and its teams as recorded,
 * so a live card can name them without the schedule (ABL-049).
 */
/** A stopped stream's match, and whether the camera ended it (#183). */
function ofStopped(meta: StreamMeta): Pick<StreamPublicInfo, "matchId" | "homeTeam" | "awayTeam" | "ended"> {
  return { ...ofMatch(meta), ...(meta.endedBy === "camera" && { ended: true as const }) };
}

function ofMatch(meta: StreamMeta | undefined): Pick<StreamPublicInfo, "matchId" | "homeTeam" | "awayTeam"> {
  return {
    ...(meta?.matchId && { matchId: meta.matchId }),
    ...(meta?.homeTeam && meta.awayTeam && { homeTeam: meta.homeTeam, awayTeam: meta.awayTeam }),
  };
}

/** A typed team name, trimmed, or "" when none was typed. */
function typed(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** The camera as its recordings name it (#264): the paired device, else the app's own id for the phone. */
function cameraIdOf(broadcaster: string, deviceId: unknown): string | undefined {
  if (broadcaster.startsWith("device:")) return broadcaster.slice("device:".length);
  return typeof deviceId === "string" && deviceId ? `app:${deviceId}` : undefined;
}

/**
 * When something happened, as the camera says (#268): a press that could not be
 * sent arrives later. Never before what came before it, never in the future,
 * and a time that cannot be read is now.
 */
function eventTime(at: unknown, notBefore: string | undefined): string {
  const now = Date.now();
  const told = typeof at === "string" ? Date.parse(at) : NaN;
  const earliest = Date.parse(notBefore ?? "");
  let time = Number.isNaN(told) ? now : told;
  if (time < earliest) time = earliest;
  return new Date(Math.min(time, now)).toISOString();
}

type CameraEvent = { at?: unknown; joinId?: unknown; graphic?: unknown };

/** A camera may be minutes ahead of or behind the server. Compare starts,
 * not clocks. Keep the timestamp fallback for older outboxes after a rejoin. */
function fromBeforeRejoin(meta: StreamMeta, event?: CameraEvent): boolean {
  if (meta.joinId && event?.joinId != null) return event.joinId !== meta.joinId;
  if (meta.joinedAt === meta.createdAt) return false;
  const pressed = typeof event?.at === "string" ? Date.parse(event.at) : NaN;
  return !Number.isNaN(pressed) && pressed < Date.parse(meta.joinedAt ?? "");
}

/** The previous part can still be saving when a fresh one starts. Wait for
 * every such manifest before stitching, never before accepting a rejoin. */
const savingPauses = new WeakMap<StreamMeta, Set<Promise<unknown>>>();
const switching = new WeakSet<StreamMeta>();

function retryStart(reply: FastifyReply): FastifyReply {
  return reply.code(409).send({
    error: "restreamer_not_ready",
    message: "Kunde inte fortsätta sändningen. Försök igen om en stund.",
  });
}

/** What a request says about its match, and what is known of an earlier stream's. */
type Named = { matchId?: string; team: string; opponent: string };
type Recorded = { matchId?: string; homeTeam?: string; awayTeam?: string; createdAt: string };

/**
 * Whether a returning camera films the same match as an earlier stream (#261).
 * A request that names no match at all is from an older app, or one that only
 * wants its stream back, and is taken as the same.
 */
async function isSameMatch(earlier: Recorded, asked: Named, log: FastifyBaseLogger): Promise<boolean> {
  if (asked.matchId && earlier.matchId) return asked.matchId === earlier.matchId;
  const same = (typedName: string, name: string | undefined) =>
    !typedName || typedName.toLowerCase() === (name ?? "").trim().toLowerCase();
  if (same(asked.team, earlier.homeTeam) && same(asked.opponent, earlier.awayTeam)) return true;
  if (!earlier.matchId) return false;
  // A team may be known by another name than the typed one, or have been renamed since
  try {
    const day = clubDate(new Date(earlier.createdAt));
    const found = await matches.findByTeams(day, asked.team || earlier.homeTeam || defaultHomeTeam, asked.opponent || earlier.awayTeam || defaultAwayTeam);
    return found === earlier.matchId;
  } catch (err) {
    log.warn(err, "Could not look up the returning camera's match");
    return false;
  }
}

/** Streams being started, per camera, so a request sent twice does not start two. */
const starting = new Map<string, Promise<unknown>>();

async function oneStartAtATime<T>(camera: string | undefined, start: () => Promise<T>): Promise<T> {
  if (!camera) return start();
  const before = starting.get(camera);
  const run = (async () => {
    await before?.catch(() => {});
    return start();
  })();
  starting.set(camera, run);
  try {
    return await run;
  } finally {
    if (starting.get(camera) === run) starting.delete(camera);
  }
}

/**
 * Record that a stream's live playlist is up. After a resume this is also the
 * moment viewers can see the match again, so log how long that took — the
 * budget is five seconds from the button in the app (ABL-005).
 */
function markLive(id: string, meta: StreamMeta, log: { info: (msg: string) => void }): void {
  meta.wasLive = true;
  if (!meta.resumedAt) return;
  const ms = Date.now() - new Date(meta.resumedAt).getTime();
  log.info(`Resume ${id}: live again ${ms} ms after the resume request (part ${meta.partNumber})`);
  meta.resumedAt = undefined;
}

/**
 * How long a stream may go without a running process and without the camera
 * asking about it before cleanup ends it. The camera polls its stream every
 * ten seconds while the app is open, so a camera that has lost its connection
 * and keeps retrying never reaches this. It covers a camera that is gone: an
 * app that crashed, was closed, or a phone that ran out of battery. Long
 * enough for a halftime spent without pressing pause.
 */
export const STREAM_IDLE_LIMIT_MS = 15 * 60 * 1000;
// Leave extra time for a long break with the phone locked. A polling camera
// keeps its pause indefinitely, regardless of the state of the receiver.
const PAUSE_IDLE_LIMIT_MS = 60 * 60 * 1000;

function activeStreamCount(): number {
  return [...streamMeta.values()].filter((meta) => !meta.stoppedAt && !meta.pausedAt).length;
}

/** Note that the camera is still there (see STREAM_IDLE_LIMIT_MS). */
export function noteCamera(meta: StreamMeta | undefined): void {
  if (meta) meta.cameraSeenAt = Date.now();
}

/**
 * The last sign of life of a stream: created, process running, or camera
 * asking. Cleanup ends a stream once this is older than STREAM_IDLE_LIMIT_MS.
 */
export function lastSignOfLife(meta: StreamMeta): number {
  return Math.max(new Date(meta.createdAt).getTime() || 0, meta.lastRunningAt ?? 0, meta.cameraSeenAt ?? 0);
}

/**
 * End a stream and make its recording playable. Used by the camera's stop and
 * by cleanup, so a match ended either way is stitched the same.
 */
export async function endStream(
  id: string,
  meta: StreamMeta,
  log: FastifyBaseLogger,
  endedBy: NonNullable<StreamMeta["endedBy"]>,
): Promise<void> {
  const stoppedAt = new Date().toISOString();
  meta.stoppedAt = stoppedAt;
  meta.endedBy = endedBy;
  // The guest space's 14 days count from here (#52).
  guestSpaces.streamEnded(id, stoppedAt).catch((err) => log.error(err, "Could not note the guest space's end"));

  const durationSeconds = Math.round((new Date(stoppedAt).getTime() - new Date(meta.createdAt).getTime()) / 1000);
  minio.updateVodEntry(id, { stoppedAt, durationSeconds }).catch((err) => {
    log.error(err, "Failed to finalize VOD entry");
  });
  saveStreamMetaSoon(minio, log);
  viewers.delete(id);
  // What viewers saw of the sponsors is saved now, not in up to five minutes (#139).
  sponsorStats.streamStopped(meta.matchId ?? id).catch((err) => log.warn(err, "Could not save the sponsor counts"));

  // Stop collecting segments and build the final part manifest
  const collector = collectors.get(id);
  if (collector) {
    collectors.delete(id);
    await collector.stop().catch((err) => log.error(err, `Could not finish collecting ${id}`));
  }

  const saving = savingPauses.get(meta);
  if (saving?.size) await Promise.all(saving);

  // A cover frame from the first period; the live picture goes (ABL-045)
  void recordingStopped(id, meta.partNumber ?? 1, log);

  // All recordings are played from index.m3u8, which only stitching writes.
  // With every segment in, the highlights that waited can be made (#267).
  void finishRecording(id, log, () => resolvePendingOf(id, log));
}

/** Take a stream that is on out of the count, end it and remove its process. */
async function stopStream(
  id: string,
  meta: StreamMeta,
  log: FastifyBaseLogger,
  endedBy: NonNullable<StreamMeta["endedBy"]>,
): Promise<void> {
  if (meta.pausedAt) {
    oscManager.pausedStreamEnded();
  } else {
    oscManager.streamEnded();
  }
  // The collector's last poll needs the process, so it goes first
  await endStream(id, meta, log, endedBy);
  deleteProcessSoon(id, log);
}

/** Delete a Restreamer process in the background. The cleanup timer will catch any stragglers. */
function deleteProcessSoon(id: string, log: FastifyBaseLogger): void {
  restreamer.deleteProcess(id).catch((err) => {
    log.warn(err, `Could not delete Restreamer process for ${id} (may already be stopped)`);
  });
}

/** Recover only the part we started reading. A stop, pause or another
 * recovery can win while storage is answering. */
async function recoverCollector(id: string, meta: StreamMeta, log: FastifyBaseLogger): Promise<SegmentCollector | undefined> {
  const part = meta.partNumber;
  const timeline = await SegmentCollector.readCheckpoint(minio, id, part);
  if (!timeline.length && (await minio.listKeys(`${id}/p${part}_`)).some((key) => key.endsWith(".ts"))) {
    throw new Error(`Missing timeline for stored segments of ${id} part ${part}`);
  }
  if (streamMeta.get(id) !== meta || meta.stoppedAt || meta.pausedAt || meta.partNumber !== part) return;
  const saved = collectors.get(id);
  if (saved) return saved;
  const collector = new SegmentCollector(id, () => restreamer.baseUrlValue, minio, log, part, timeline);
  collectors.set(id, collector);
  collector.start();
  return collector;
}

/** One unreadable part must not prevent other cameras resuming after a restart.
 * Retry even if the camera stays connected and never asks to rejoin. */
export async function recoverAfterRestart(id: string, meta: StreamMeta, log: FastifyBaseLogger, delay = 2000): Promise<void> {
  if (streamMeta.get(id) !== meta || meta.stoppedAt || meta.pausedAt || collectors.has(id)) return;
  try {
    await recoverCollector(id, meta, log);
  } catch (err) {
    log.warn(err, `Could not recover ${id}'s timeline. Retrying in ${delay} ms`);
    setTimeout(() => recoverAfterRestart(id, meta, log, Math.min(delay * 2, 60000)), delay).unref();
  }
}

/** A server restart can leave metadata without its in-memory collector.
 * Restore that timeline before accepting a reconnect. A failed API call is
 * not proof of a lost receiver; getProcess() would conflate the two (#321). */
async function restoreReceiver(id: string, meta: StreamMeta, log: FastifyBaseLogger): Promise<void> {
  switching.add(meta);
  try {
    const processes = await restreamer.listManagedProcesses();
    if (meta.stoppedAt) return;
    const collector = collectors.get(id) ?? await recoverCollector(id, meta, log);
    if (meta.stoppedAt) return;
    if (!collector) throw new Error(`Stream changed while restoring ${id}`);
    collector.start();
    if (!processes.some((p) => p.config.id === config.PROCESS_PREFIX + id)) {
      await restreamer.createProcess(id, { recording: false, partNumber: meta.partNumber });
      if (meta.stoppedAt) return;
      collector.receiverReplaced();
      meta.wasLive = false;
    }
    // This stream was already counted. Cancel any idle countdown without
    // counting it a second time.
    oscManager.syncActiveCount(activeStreamCount());
  } finally {
    switching.delete(meta);
    if (meta.stoppedAt) deleteProcessSoon(id, log);
  }
}

/** Leave the pause intact until Restreamer confirms the switch. A stop can
 * win while the request is in flight, including a switch that recreates the
 * process after the stop has already removed it (#323). */
async function resumePaused(id: string, meta: StreamMeta, log: FastifyBaseLogger, at?: unknown): Promise<void> {
  const pausedAt = meta.pausedAt;
  const next = meta.partNumber + 1;
  const resumeStarted = Date.now();
  switching.add(meta);
  try {
    const how = await restreamer.switchPart(id, next);
    log.info(`Resume ${id}: process ${how} for part ${next} in ${Date.now() - resumeStarted} ms`);
  } finally {
    switching.delete(meta);
    if (meta.stoppedAt) deleteProcessSoon(id, log);
  }
  if (meta.stoppedAt) return;

  meta.partNumber = next;
  if (meta.pauseType !== "timeout") meta.periodNumber++;
  meta.pausedAt = undefined;
  meta.pauseType = undefined;
  meta.resumedAt = new Date(resumeStarted).toISOString();
  meta.wasLive = false;
  oscManager.streamResumed();

  // When the pause ended, so what is missing after it can be told from the pause itself (#263)
  const last = meta.pauses?.at(-1);
  if (last && last.n === meta.partNumber - 1) {
    meta.pauses = [...meta.pauses!.slice(0, -1), { ...last, resumedAt: eventTime(at, last.at ?? pausedAt) }];
    minio.updateVodEntry(id, { pauses: meta.pauses }).catch((err) => {
      log.error(err, `Failed to save when the pause ended for ${id}`);
    });
  }

  // Start collecting segments for the new part
  const collector = new SegmentCollector(id, () => restreamer.baseUrlValue, minio, log, meta.partNumber);
  collector.start();
  collectors.set(id, collector);
  saveStreamMetaSoon(minio, log);
}

export default async function streamRoutes(app: FastifyInstance): Promise<void> {
  app.get("/api/camera/graphics/themes", async (request, reply) => {
    if (!(await requireBroadcasterAuth(request, reply))) return;
    if (!(await broadcasterOf(request)).startsWith("device:")) return reply.code(403).send({ error: "camera_required" });
    return reply.header("Cache-Control", "no-store").send({ themes: THEMES, version: GRAPHIC_VERSION });
  });

  // POST /api/streams — Create a new stream (or resume existing one for same device)
  app.post<{ Body: CreateStreamBody }>("/api/streams", async (request, reply) => {
    if (!(await requireBroadcasterAuth(request, reply))) return;

    const { name, deviceId } = request.body || {};
    if (!name || typeof name !== "string" || name.trim().length === 0) {
      return reply.code(400).send({ error: "missing_name", message: "Namn saknas" });
    }
    const broadcaster = await broadcasterOf(request);
    const cameraId = cameraIdOf(broadcaster, deviceId);
    return oneStartAtATime(cameraId, () => startStream(request, reply, broadcaster, cameraId));
  });

  async function startStream(
    request: FastifyRequest<{ Body: CreateStreamBody }>,
    reply: FastifyReply,
    broadcaster: string,
    cameraId: string | undefined,
  ): Promise<FastifyReply> {
    const { name, deviceId, opponent, team, matchId, resumeStreamId, cameraGraphics, cameraTheme } = request.body;
    if (cameraGraphics !== undefined && typeof cameraGraphics !== "boolean") return reply.code(400).send({ error: "invalid_camera_graphics" });
    if (cameraTheme !== undefined && cameraGraphics !== true) return reply.code(400).send({ error: "camera_graphics_required" });
    let theme: string | null = null;
    if (cameraGraphics === true) {
      if (!broadcaster.startsWith("device:")) return reply.code(403).send({ error: "camera_required" });
      if (typeof matchId !== "string" || !matchId) return reply.code(400).send({ error: "match_required" });
      try { theme = checkedTheme(cameraTheme ?? null); }
      catch { return reply.code(400).send({ error: "invalid_theme" }); }
    }

    // A match picked from the schedule (ABL-048), looked up before anything
    // starts so an unknown one starts nothing. If the schedule cannot be read,
    // the broadcast goes ahead as one without a match: it must not fail on that.
    let scheduled: MatchSummary | null = null;
    if (matchId !== undefined && matchId !== null && matchId !== "") {
      let lookedUp = true;
      try {
        scheduled = typeof matchId === "string" ? await matches.summary(matchId) : null;
      } catch (err) {
        lookedUp = false;
        request.log.warn(err, `Could not read the schedule for match ${String(matchId)}`);
      }
      if (!scheduled && lookedUp) {
        return reply.code(404).send({
          error: "match_not_found",
          message: "Matchen finns inte i schemat längre. Välj en annan match, eller Annan match.",
        });
      }
    }

    if (cameraGraphics === true && !scheduled) return reply.code(503).send({ error: "match_unavailable" });

    if (cameraGraphics === true) {
      try { await graphicsSettings.read(); }
      catch { return reply.code(503).send({ error: "graphics_unavailable" }); }
    }

    // Ensure Restreamer is available
    let oscState = oscManager.getState();
    if (oscState === "stopping") {
      // Grace period active — instant cancel, Restreamer is still running
      try {
        await oscManager.ensureRunning();
        oscState = oscManager.getState();
      } catch {
        // Fall through to state check below
      }
    } else if (oscState === "stopped") {
      // Restreamer is fully stopped — kick off start in background (takes 1-3 min)
      // Don't block the request; return 409 and let the client retry
      oscManager.ensureRunning().catch((err) => {
        app.log.error(err, "Background Restreamer start failed");
      });
      return reply.code(409).send({
        error: "restreamer_not_ready",
        message: "Sändningsmotorn startar automatiskt. Försök igen om ca 1 minut.",
      });
    }
    const oscInfo = oscManager.getInfo();
    // Started and counting down for lack of a stream is up: this stream is
    // the one it waits for (ensureRunning starts the countdown again).
    if (!oscManager.isUp() || !oscInfo) {
      const stateMessages: Record<string, string> = {
        starting: "Sändningsmotorn startar. Vänta tills den är redo och försök igen (~1 min).",
        stopping: "Sändningsmotorn håller på att stängas ner. Försök igen om en stund.",
      };
      return reply.code(409).send({
        error: "restreamer_not_ready",
        message: stateMessages[oscState] || "Sändningsmotorn är inte redo.",
      });
    }
    restreamer.rtmpHost = oscInfo.rtmpHost;

    const displayName = `${name.trim()} kamera`;
    const typedTeam = typed(team);
    const typedOpponent = typed(opponent);
    const asked: Named = {
      matchId: typeof matchId === "string" && matchId ? matchId : undefined,
      team: typedTeam || (scheduled?.ownTeam.name ?? ""),
      opponent: typedOpponent || (scheduled?.opponent.name ?? ""),
    };

    // Reconnect to an ACTIVE (non-stopped) stream of this camera: the one it
    // names (#261), else one with the same device and name. Stopped streams
    // always create a new one to avoid overwriting previous recordings in MinIO.
    const ownStreams = [...streamMeta]
      .filter(([existingId, meta]) => {
        if (meta.stoppedAt) return false;
        const sameCamera = (!!cameraId && meta.cameraId === cameraId) || (!!deviceId && meta.deviceId === deviceId);
        if (!sameCamera) return false;
        return existingId === resumeStreamId || (!!deviceId && meta.deviceId === deviceId && meta.name === displayName);
      })
      .sort(([a], [b]) => Number(b === resumeStreamId) - Number(a === resumeStreamId));
    for (const [existingId, meta] of ownStreams) {
      const sameMatch = await isSameMatch(meta, asked, request.log);
      if (meta.stoppedAt) return retryStart(reply);
      if (!sameMatch) {
        // Another match: it must not end up in the last one's recording
        request.log.info(`Camera of ${existingId} came back with another match, ending it`);
        await stopStream(existingId, meta, request.log, "camera").catch((err) => {
          request.log.error(err, `Could not end ${existingId} properly`);
        });
        continue;
      }

      noteCamera(meta);
      if (switching.has(meta)) return retryStart(reply);
      const vod = (await minio.readVodIndex().catch(() => [])).find((v) => v.id === existingId);
      if (meta.stoppedAt || switching.has(meta)) return retryStart(reply);
      try {
        if (meta.pausedAt) {
          await resumePaused(existingId, meta, request.log);
        } else {
          await restoreReceiver(existingId, meta, request.log);
        }
      } catch (err) {
        request.log.error(err, `Could not resume ${existingId} for a returning camera`);
        return retryStart(reply);
      }

      if (meta.stoppedAt) return retryStart(reply);
      meta.joinedAt = new Date().toISOString();
      meta.joinId = crypto.randomUUID();
      saveStreamMetaSoon(minio, request.log);
      const info: StreamInfo = {
        id: existingId,
        joinId: meta.joinId,
        name: meta.name,
        rtmpUrl: restreamer.rtmpUrl(existingId),
        hlsUrl: restreamer.hlsUrl(existingId, meta.partNumber),
        createdAt: meta.createdAt,
        ...ofMatch(meta),
        // The recording follows a change to its match; the stream's own copy does not
        homeTeam: vod?.homeTeam ?? meta.homeTeam,
        awayTeam: vod?.awayTeam ?? meta.awayTeam,
        resumed: true,
        partNumber: meta.partNumber,
      };
      return reply.code(200).send({ ...info, cameraControlled: meta.graphics?.cameraControlled === true });
    }

    // "Fortsätt matchen" for a stream that has been ended since: a new one, of
    // the same match, also when the request does not say which or midnight has passed.
    let earlier: VodEntry[] = [];
    try {
      earlier = await minio.readVodIndex();
    } catch (err) {
      request.log.warn(err, "Could not read the recordings, so this one starts a film of its own");
      if (scheduled) return reply.code(503).send({ error: "recordings_unavailable" });
    }
    if (!scheduled && typeof resumeStreamId === "string" && resumeStreamId) {
      const before = earlier.find((v) => v.id === resumeStreamId);
      if (before?.matchId && cameraId && before.cameraId === cameraId && (await isSameMatch(before, asked, request.log))) {
        scheduled = await matches.summary(before.matchId).catch(() => null);
      }
    }

    // No existing stream for this device — create new
    const streamId = crypto.randomUUID().slice(0, 8);

    try {
      // Restreamer recording disabled — SegmentCollector handles recording via HTTP polling
      await restreamer.createProcess(streamId, { recording: false, partNumber: 1 });

      oscManager.streamStarted();

      // Start collecting HLS segments for VOD recording
      const collector = new SegmentCollector(streamId, () => restreamer.baseUrlValue, minio, request.log, 1);
      collector.start();
      collectors.set(streamId, collector);

      const info: StreamInfo = {
        id: streamId,
        joinId: crypto.randomUUID(),
        name: displayName,
        rtmpUrl: restreamer.rtmpUrl(streamId),
        hlsUrl: restreamer.hlsUrl(streamId),
        createdAt: new Date().toISOString(),
      };

      // The match this recording belongs to: the one picked, or else one on
      // the same day between the same teams, made now if there is none, so
      // an older app or "Annan match" still lands on a match (ABL-048). A team
      // typed in the app joins the registry on the way (ABL-047).
      let match = scheduled;
      if (!match) {
        try {
          match = await matches.forRecording(
            clubDate(new Date(info.createdAt)),
            typedTeam || defaultHomeTeam,
            typedOpponent || defaultAwayTeam,
            { own: !!typedTeam, opponent: !!typedOpponent },
          );
        } catch (err) {
          request.log.warn(err, "Could not put the recording on a match");
        }
      }

      // The match's teams, or the ones typed in the app
      const homeTeam = match?.ownTeam.name ?? (typedTeam || defaultHomeTeam);
      const awayTeam = match?.opponent.name ?? (typedOpponent || defaultAwayTeam);

      // One film with what this camera has already filmed of the match (#264)
      const since = Date.now() - CHAIN_WINDOW_MS;
      const filmedBefore = match && cameraId
        ? earlier
            .filter((v) => v.matchId === match.id && v.cameraId === cameraId && Date.parse(v.createdAt) >= since)
            .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
            .at(-1)
        : undefined;
      const chain = {
        ...(cameraId && { cameraId }),
        ...(filmedBefore && { continues: filmKey(filmedBefore) }),
      };

      const teamId = await (match ? matches.graphicsTeamId(match.id) : teams.findByName(homeTeam).then((t) => t?.id))
        .catch((err) => {
          request.log.warn(err, "Could not look up the team for match graphics");
          return null;
        });
      const graphics = await graphicsSettings.atStart((settings) => {
        const previous = match
          ? [...earlier, ...streamMeta.values()].filter((entry) => entry.matchId === match.id)
          : [];
        const chosen = filmedBefore
          ? savedGraphics(recordingsOfFilm(earlier, filmedBefore.id)[0]?.graphics)
          : firstGraphics(previous) ?? savedGraphics({ ...resolveGraphics(settings, {
            match, teamId, at: new Date(info.createdAt),
          }), ...(cameraGraphics === true && { cameraControlled: true as const, ...(theme && { theme }) }) });
        streamMeta.set(streamId, {
          name: displayName,
          createdAt: info.createdAt,
          deviceId,
          ...chain,
          partNumber: 1,
          periodNumber: 1,
          completedParts: [],
          ...(match && { matchId: match.id }),
          homeTeam,
          awayTeam,
          cameraSeenAt: Date.now(),
          joinedAt: info.createdAt,
          joinId: info.joinId,
          graphics: chosen,
        });
        return chosen;
      }, (err) => request.log.warn(err, "Could not read the match graphics settings"));
      saveStreamMetaSoon(minio, request.log);

      // The camera's announced match has started. Every status after this
      // follows the stream itself (ABL-051).
      streamStartedBy(broadcaster, match?.id);

      // Create VOD entry with the same teams
      const vodEntry: VodEntry = {
        id: streamId,
        matchTitle: `${homeTeam} vs ${awayTeam}`,
        location: match ? match.venue ?? "" : clubManifest.venue,
        homeTeam,
        awayTeam,
        matchDate: match?.date ?? clubDate(new Date(info.createdAt)),
        cameraName: name.trim(),
        hlsUrl: `/api/vod/${streamId}/playlist.m3u8`,
        createdAt: info.createdAt,
        ...(match && { matchId: match.id }),
        ...chain,
        graphics,
      };

      minio.addVodEntry(vodEntry).catch((err) => {
        request.log.error(err, "Failed to save VOD entry");
      });

      return reply.code(201).send({ ...info, homeTeam, awayTeam, ...(match && { matchId: match.id }), partNumber: 1, cameraControlled: graphics?.cameraControlled === true });
    } catch (err) {
      request.log.error(err, "Failed to create stream");
      return reply.code(500).send({
        error: "stream_creation_failed",
        message: "Kunde inte skapa strömmen. Försök igen.",
      });
    }
  }

  // PATCH /api/streams/:id/pause — Pause a live stream.
  // Body { type: "period" | "timeout" } is optional; older cameras send none and
  // get a period break, which is what every pause used to be. `at` says when it
  // was pressed, for one that could not be sent at once (#268).
  app.patch<{ Params: { id: string }; Body: CameraEvent & { type?: unknown } | undefined }>("/api/streams/:id/pause", async (request, reply) => {
    if (!(await requireBroadcasterAuth(request, reply))) return;

    const { id } = request.params;
    const meta = streamMeta.get(id);

    const requestedType = request.body?.type ?? "period";
    if (!PAUSE_TYPES.includes(requestedType as PauseType)) {
      return reply.code(400).send({ error: "invalid_pause_type", message: "Okänd paustyp" });
    }
    const pauseType = requestedType as PauseType;

    if (!meta) {
      return reply.code(404).send({ error: "not_found", message: "Strömmen hittades inte" });
    }
    if (fromBeforeRejoin(meta, request.body)) {
      request.log.info(`A pause of ${id} pressed before the camera came back is not used`);
      return reply.code(204).send();
    }
    if (meta.stoppedAt) {
      return reply.code(409).send({ error: "already_stopped", message: "Strömmen är redan stoppad" });
    }
    if (switching.has(meta)) return retryStart(reply);
    if (meta.pausedAt) {
      return reply.code(409).send({ error: "already_paused", message: "Strömmen är redan pausad" });
    }
    noteCamera(meta);

    // Claim this part before waiting for storage. A retry sees it paused;
    // a rejoin can start a new collector that this handler must not remove.
    const pauseCollector = collectors.get(id);
    collectors.delete(id);
    meta.pausedAt = eventTime(request.body?.at, meta.pauses?.at(-1)?.resumedAt ?? meta.createdAt);
    meta.pauseType = pauseType;
    meta.completedParts.push(meta.partNumber);
    // The pause segments only say "pause N"; the replay needs to know which kind it was.
    meta.pauses = [...(meta.pauses ?? []), { n: meta.partNumber, type: pauseType, at: meta.pausedAt }];
    saveStreamMetaSoon(minio, request.log);
    minio.updateVodEntry(id, { pauses: meta.pauses }).catch((err) => {
      request.log.error(err, `Failed to save pause type for ${id}`);
    });

    // Upload pause marker segments (fire-and-forget, with logging)
    const pauseNumber = meta.partNumber;
    uploadPauseSegments(minio, id, pauseNumber).catch((err) => {
      request.log.error(err, `Failed to upload pause segments for ${id}`);
    });

    // The Restreamer process is kept through the pause (ABL-005). The camera
    // disconnects, the process waits for it, and resuming only has to point it
    // at the next part — nothing has to be built up again.
    oscManager.streamPaused();

    const result = {
      status: "paused",
      pauseType,
      pausedAt: meta.pausedAt,
      period: meta.periodNumber,
      ...(pauseType === "period" && { sponsorSurface: slotForPeriodBreak(periodBreakNumber(meta.pauses)) ?? undefined }),
    };
    if (pauseCollector) {
      const pending = savingPauses.get(meta) ?? new Set<Promise<unknown>>();
      savingPauses.set(meta, pending);
      const saving = pauseCollector.pause().catch((err) => request.log.error(err, `Could not finish part ${pauseNumber} of ${id}`));
      pending.add(saving);
      await saving;
      pending.delete(saving);
    }
    return reply.code(200).send(result);
  });

  // PATCH /api/streams/:id/resume — Resume a paused stream. { at } as for the pause.
  app.patch<{ Params: { id: string }; Body: CameraEvent | undefined }>("/api/streams/:id/resume", async (request, reply) => {
    if (!(await requireBroadcasterAuth(request, reply))) return;

    const { id } = request.params;
    const meta = streamMeta.get(id);

    if (!meta) {
      return reply.code(404).send({ error: "not_found", message: "Strömmen hittades inte" });
    }
    if (fromBeforeRejoin(meta, request.body)) return reply.code(204).send();
    if (switching.has(meta)) return retryStart(reply);
    if (!meta.pausedAt) {
      return reply.code(409).send({ error: "not_paused", message: "Strömmen är inte pausad" });
    }
    if (meta.stoppedAt) {
      return reply.code(409).send({ error: "already_stopped", message: "Strömmen är redan stoppad" });
    }

    // Ensure Restreamer is running. The health poll restarts a lost instance on
    // its own while a stream is paused; this covers a resume that beats it there.
    const oscState = oscManager.getState();
    const oscInfo = oscManager.getInfo();
    if (oscState !== "running" || !oscInfo) {
      if (oscState === "stopped") {
        oscManager.ensureRunning().catch((err) => {
          request.log.error(err, "Background Restreamer start failed");
        });
      }
      return reply.code(409).send({
        error: "restreamer_not_ready",
        message: "Sändningsmotorn är inte redo. Försök igen.",
      });
    }
    restreamer.rtmpHost = oscInfo.rtmpHost;
    noteCamera(meta);

    try {
      await resumePaused(id, meta, request.log, request.body?.at);
      if (meta.stoppedAt) return reply.code(409).send({ error: "already_stopped", message: "Strömmen är redan stoppad" });
      return reply.code(200).send({
        status: "resumed",
        rtmpUrl: restreamer.rtmpUrl(id),
        partNumber: meta.partNumber,
        period: meta.periodNumber,
      });
    } catch (err) {
      request.log.error(err, "Failed to create Restreamer process on resume");
      return reply.code(500).send({
        error: "resume_failed",
        message: "Kunde inte återuppta strömmen. Försök igen.",
      });
    }
  });

  // GET /api/streams — List active + recently stopped streams
  app.get("/api/streams", async (_request, reply) => {
    if (!requireViewerAuth(_request, reply)) return;

    const restreamerState = oscManager.getState();
    const restreamerAvailable = restreamerState === "running" || restreamerState === "stopping";

    // Helper: build list from metadata only (when Restreamer is unavailable)
    function metadataOnlyStreams(): StreamPublicInfo[] {
      const streams: StreamPublicInfo[] = [];
      const now = Date.now();
      for (const [streamId, meta] of streamMeta) {
        if (meta.stoppedAt) {
          if (now - new Date(meta.stoppedAt).getTime() > config.STOPPED_TTL_MS) continue;
          streams.push({
            id: streamId,
            name: meta.name,
            hlsUrl: restreamer.hlsUrl(streamId, meta.partNumber),
            createdAt: meta.createdAt,
            status: "stopped",
            ...ofStopped(meta),
            viewers: 0,
          });
        } else if (meta.pausedAt) {
          streams.push({
            id: streamId,
            name: meta.name,
            hlsUrl: restreamer.hlsUrl(streamId, meta.partNumber),
            dvrUrl: dvrUrl(streamId),
            createdAt: meta.createdAt,
            status: "paused",
            ...matchInfo(meta, "paused"),
            viewers: getViewerCount(streamId),
          });
        } else {
          // Active metadata but Restreamer unreachable — show as "waiting" (not "live")
          streams.push({
            id: streamId,
            name: meta.name,
            hlsUrl: restreamer.hlsUrl(streamId, meta.partNumber),
            dvrUrl: dvrUrl(streamId),
            createdAt: meta.createdAt,
            status: "waiting",
            ...matchInfo(meta, "waiting"),
            viewers: getViewerCount(streamId),
          });
        }
      }
      return streams;
    }

    // If Restreamer is not running, return metadata-only list
    if (!restreamerAvailable) {
      return reply.send(withLivePictures(metadataOnlyStreams()));
    }

    try {
      // A stream that was just ended may still have its process for a moment.
      // It is over all the same, and is listed as stopped below.
      const processes = (await restreamer.listManagedProcesses())
        .filter((p) => !streamMeta.get(p.config.id.replace(config.PROCESS_PREFIX, ""))?.stoppedAt);
      const activeIds = new Set<string>();

      // Active streams (from Restreamer) — check HLS manifest to determine live status
      const streams: StreamPublicInfo[] = await Promise.all(
        processes.map(async (p) => {
          const streamId = p.config.id.replace(config.PROCESS_PREFIX, "");
          activeIds.add(streamId);
          const meta = streamMeta.get(streamId);

          // Check BOTH Restreamer process state AND HLS manifest.
          // A process in "failed" state is not producing HLS, regardless of wasLive.
          const processExec = p.state?.exec;
          const processIsHealthy = processExec === "running";
          const partNum = meta?.partNumber ?? 1;
          const hlsLive = processIsHealthy ? await restreamer.isHlsLive(streamId, partNum) : false;

          // Track whether stream was ever live
          if (hlsLive && meta) markLive(streamId, meta, _request.log);

          // If process is in a failed/finished state (no RTMP input), override
          // wasLive to prevent the optimistic "live" status for dead streams.
          // Only "running" processes can be truly live.
          const effectiveMeta = (!processIsHealthy && meta?.wasLive)
            ? { ...meta, wasLive: false }
            : meta;

          const status = determineStreamStatus(hlsLive, effectiveMeta);

          // NOTE: We intentionally do NOT auto-stop streams here.
          // The cleanup timer (every 60s) handles stopping by checking the
          // actual Restreamer process state instead.

          return {
            id: streamId,
            name: meta?.name || streamId,
            hlsUrl: restreamer.hlsUrl(streamId, partNum),
            dvrUrl: dvrUrl(streamId),
            createdAt: meta?.createdAt || "",
            status,
            ...matchInfo(meta, status),
            viewers: getViewerCount(streamId),
          };
        })
      );

      // Stopped streams (metadata with stoppedAt, within TTL)
      const now = Date.now();
      for (const [streamId, meta] of streamMeta) {
        if (activeIds.has(streamId) || !meta.stoppedAt) continue;
        if (now - new Date(meta.stoppedAt).getTime() > config.STOPPED_TTL_MS) continue;
        streams.push({
          id: streamId,
          name: meta.name,
          hlsUrl: restreamer.hlsUrl(streamId, meta.partNumber),
          createdAt: meta.createdAt,
          status: "stopped",
          ...ofStopped(meta),
          viewers: 0,
        });
      }

      // Paused streams (metadata with pausedAt, no active Restreamer process)
      for (const [streamId, meta] of streamMeta) {
        if (activeIds.has(streamId) || !meta.pausedAt || meta.stoppedAt) continue;
        streams.push({
          id: streamId,
          name: meta.name,
          hlsUrl: restreamer.hlsUrl(streamId, meta.partNumber),
          dvrUrl: dvrUrl(streamId),
          createdAt: meta.createdAt,
          status: "paused",
          ...matchInfo(meta, "paused"),
          viewers: getViewerCount(streamId),
        });
      }

      // Waiting streams (metadata exists, no Restreamer process yet, not stopped/paused)
      // This catches newly created streams where the process hasn't appeared in
      // listManagedProcesses() yet (race condition / API lag).
      for (const [streamId, meta] of streamMeta) {
        if (activeIds.has(streamId) || meta.stoppedAt || meta.pausedAt) continue;
        // Stream has metadata but no process — show as "waiting"
        streams.push({
          id: streamId,
          name: meta.name,
          hlsUrl: restreamer.hlsUrl(streamId, meta.partNumber),
          dvrUrl: dvrUrl(streamId),
          createdAt: meta.createdAt,
          status: "waiting",
          ...matchInfo(meta, "waiting"),
          viewers: getViewerCount(streamId),
        });
      }

      return reply.send(withLivePictures(streams));
    } catch (err) {
      // Restreamer API failed (crashed/503/504) — fall back to metadata
      _request.log.error(err, "Restreamer API unavailable, falling back to cached metadata");
      return reply.send(withLivePictures(metadataOnlyStreams()));
    }
  });

  // GET /api/streams/:id — Get a specific stream
  app.get<{ Params: { id: string } }>(
    "/api/streams/:id",
    async (request, reply) => {
      if (!(await requireViewerOrBroadcasterAuth(request, reply))) return;

      const { id } = request.params;
      const meta = streamMeta.get(id);

      // The camera polls its own stream: that is how cleanup knows it is
      // still there while it reconnects (STREAM_IDLE_LIMIT_MS).
      if (typeof request.headers["x-device-token"] === "string") noteCamera(meta);

      const partNum = meta?.partNumber ?? 1;

      // Check if stopped (within TTL)
      if (meta?.stoppedAt) {
        const age = Date.now() - new Date(meta.stoppedAt).getTime();
        if (age <= config.STOPPED_TTL_MS) {
          return reply.send({
            id,
            name: meta.name,
            hlsUrl: restreamer.hlsUrl(id, partNum),
            createdAt: meta.createdAt,
            status: "stopped",
            ...ofStopped(meta),
            viewers: 0,
          } satisfies StreamPublicInfo);
        }
        return reply.code(404).send({ error: "Stream not found" });
      }

      // Check if paused
      if (meta?.pausedAt && !meta.stoppedAt) {
        return reply.send({
          id,
          name: meta.name,
          hlsUrl: restreamer.hlsUrl(id, partNum),
          dvrUrl: dvrUrl(id),
          createdAt: meta.createdAt,
          status: "paused",
          ...matchInfo(meta, "paused"),
          viewers: getViewerCount(id),
        } satisfies StreamPublicInfo);
      }

      // Try Restreamer — but fall back to metadata if Restreamer is unavailable.
      // A Restreamer API failure must NEVER cause a 500 that kills the frontend player.
      try {
        const process = await restreamer.getProcess(id);
        if (!process) {
          // Process not found in Restreamer — but if metadata exists (not stopped, not paused),
          // the stream was recently created and the process hasn't registered yet.
          // Return "waiting" instead of 404 to prevent the frontend from closing the player.
          if (meta && !meta.stoppedAt && !meta.pausedAt) {
            return reply.send({
              id,
              name: meta.name,
              hlsUrl: restreamer.hlsUrl(id, partNum),
              dvrUrl: dvrUrl(id),
              createdAt: meta.createdAt,
              status: "waiting",
              ...matchInfo(meta, "waiting"),
              viewers: getViewerCount(id),
            } satisfies StreamPublicInfo);
          }
          return reply.code(404).send({ error: "Stream not found" });
        }

        // Check BOTH process state AND HLS manifest
        const processExec = process.state?.exec;
        const processIsHealthy = processExec === "running";
        const hlsLive = processIsHealthy ? await restreamer.isHlsLive(id, partNum) : false;

        // Track wasLive for accurate status
        if (hlsLive && meta) markLive(id, meta, request.log);

        // If process is failed (no RTMP input), override wasLive to prevent
        // the optimistic "live" status for dead streams.
        const effectiveMeta = (!processIsHealthy && meta?.wasLive)
          ? { ...meta, wasLive: false }
          : meta;

        const status = determineStreamStatus(hlsLive, effectiveMeta);

        // NOTE: No auto-stop here. The cleanup timer handles marking streams
        // as stopped based on the actual Restreamer process state.

        const info: StreamPublicInfo = {
          id,
          name: meta?.name || id,
          hlsUrl: restreamer.hlsUrl(id, partNum),
          dvrUrl: dvrUrl(id),
          createdAt: meta?.createdAt || "",
          status,
          ...matchInfo(meta, status),
          viewers: getViewerCount(id),
        };

        return reply.send(info);
      } catch (err) {
        // Restreamer API failed — fall back to metadata to keep the player alive.
        // The stream is probably still running; we just can't confirm HLS status right now.
        request.log.warn(err, `Restreamer API error for stream ${id}, falling back to metadata`);

        if (meta && !meta.stoppedAt && !meta.pausedAt) {
          // Use last known status: if wasLive, report "live" (optimistic)
          const fallbackStatus = determineStreamStatus(false, meta);
          return reply.send({
            id,
            name: meta.name,
            hlsUrl: restreamer.hlsUrl(id, partNum),
            dvrUrl: dvrUrl(id),
            createdAt: meta.createdAt,
            status: fallbackStatus,
            ...matchInfo(meta, fallbackStatus),
            viewers: getViewerCount(id),
          } satisfies StreamPublicInfo);
        }

        // No metadata — truly unknown stream
        return reply.code(404).send({ error: "Stream not found" });
      }
    }
  );

  // DELETE /api/streams/:id — Stop stream (keep metadata for TTL). `at`: when
  // it was pressed, from the camera's queue.
  app.delete<{ Params: { id: string }; Body: CameraEvent | undefined }>(
    "/api/streams/:id",
    async (request, reply) => {
      if (!(await requireBroadcasterAuth(request, reply))) return;

      const { id } = request.params;

      const meta = streamMeta.get(id);
      // A stop that arrives again (the app retrying after a timeout) must not
      // count the stream out twice or stitch it again.
      if (meta?.stoppedAt) return reply.code(204).send();
      if (meta && fromBeforeRejoin(meta, request.body)) {
        request.log.info(`A stop of ${id} pressed before the camera came back is not used`);
        return reply.code(204).send();
      }

      if (meta) {
        if (request.body?.graphic !== undefined) {
          // A slow or unavailable graphics store must not prevent stopping video.
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            const saved = await Promise.race([
              broadcasterOf(request).then(by => saveConfirmedStopGraphic(app, id, meta, by, request.body?.graphic)),
              new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), 2000); }),
            ]);
            if (!saved) request.log.warn({ streamId: id }, "Confirmed stop graphic could not be verified or saved in time");
          } catch (err) {
            request.log.warn(err, "Could not save confirmed stop graphic");
          } finally {
            if (timer) clearTimeout(timer);
          }
        }
        await stopStream(id, meta, request.log, "camera");
      } else {
        oscManager.streamEnded();
        viewers.delete(id);
        deleteProcessSoon(id, request.log);
      }

      return reply.code(204).send();
    }
  );

  // POST /api/streams/:id/view?v=<viewerId> — Register viewer heartbeat (no auth).
  // Counted per player id, not per IP: behind the platform's proxies every
  // request comes from a proxy address. Only streams that are live count, so
  // nobody can fill memory with made-up stream ids.
  app.post<{ Params: { id: string }; Querystring: { v?: string } }>(
    "/api/streams/:id/view",
    async (request, reply) => {
      const { id } = request.params;
      const viewerId = request.query.v;
      const meta = streamMeta.get(id);
      if (isValidViewerId(viewerId) && meta && !meta.stoppedAt) {
        registerViewer(id, viewerId);
      }
      return reply.code(204).send();
    }
  );

  // POST /api/streams/:id/view/leave?v=<viewerId> — The player closed (no auth).
  // A POST so the browser can send it with sendBeacon while the page goes away.
  app.post<{ Params: { id: string }; Querystring: { v?: string } }>(
    "/api/streams/:id/view/leave",
    async (request, reply) => {
      const viewerId = request.query.v;
      if (isValidViewerId(viewerId)) removeViewer(request.params.id, viewerId);
      return reply.code(204).send();
    }
  );

  async function cleanupStaleStreams(): Promise<void> {
    await sweepStreams(app.log);
  }
  setInterval(cleanupStaleStreams, 60_000);

  // --- Finalize orphaned VOD entries ---
  // Entries without stoppedAt that are older than 1 hour are likely from
  // crashed streams or backend restarts. Mark them as finished.
  async function finalizeOrphanedVods(): Promise<void> {
    try {
      const entries = await minio.readVodIndex();
      const now = Date.now();
      const ONE_HOUR = 60 * 60 * 1000;

      for (const entry of entries) {
        if (entry.stoppedAt) continue;
        const ageMs = now - new Date(entry.createdAt).getTime();
        if (ageMs < ONE_HOUR) continue;

        // A stream this server still runs is a long match, not an orphan:
        // its stop, or cleanup, finishes it.
        const meta = streamMeta.get(entry.id);
        if (meta && !meta.stoppedAt) continue;

        // This entry is orphaned — mark as finalized so it appears in VOD list.
        // Duration is unknown, so leave durationSeconds undefined (passes the VOD filter).
        // Updated under the index lock, so a concurrent stop is not overwritten.
        await minio.updateVodEntry(entry.id, { stoppedAt: entry.createdAt });
        if (meta) void finishRecording(entry.id, app.log, () => resolvePendingOf(entry.id, app.log));
        app.log.info(`Finalized orphaned VOD entry ${entry.id} (age: ${Math.round(ageMs / 60000)} min)`);
      }
    } catch (err) {
      app.log.error(err, "VOD orphan cleanup error");
    }
  }

  // Run orphan cleanup on startup (after 10s delay) and then every 30 minutes
  setTimeout(finalizeOrphanedVods, 10_000);
  setInterval(finalizeOrphanedVods, 30 * 60 * 1000);
}

// --- Auto-cleanup of stale streams ---
export async function sweepStreams(log: FastifyBaseLogger): Promise<void> {
  try {
    const running = oscManager.isUp();
    // A failed listing does not prove that any receiver has disappeared.
    const processes = running ? await restreamer.listManagedProcesses() : [];
    const listed = new Set<string>();
    let unclaimed = 0;
    for (const p of processes) {
      const id = p.config.id.replace(config.PROCESS_PREFIX, "");
      listed.add(id);
      const meta = streamMeta.get(id);
      if (!meta) {
        const created = p.created_at ? p.created_at * 1000 : Date.now();
        if (Date.now() - created > 10 * 60 * 1000) {
          deleteProcessSoon(id, log);
        } else {
          unclaimed++;
        }
      } else if (meta.stoppedAt) {
        // A stop may have been unable to delete the process at the time.
        if (Date.now() - Date.parse(meta.stoppedAt) > 2 * 60 * 1000) deleteProcessSoon(id, log);
      } else if (!meta.pausedAt && p.state?.exec === "running") {
        // A receiver kept through a pause is not evidence the camera is there.
        meta.lastRunningAt = Date.now();
      }
    }

    // Walk the metadata too. A missing process or an abandoned pause would
    // otherwise keep the phone's uploaded recording waiting forever (#320).
    for (const [id, meta] of streamMeta) {
      if (meta.stoppedAt) continue;
      const quietMs = Date.now() - lastSignOfLife(meta);
      if (quietMs <= (meta.pausedAt ? PAUSE_IDLE_LIMIT_MS : STREAM_IDLE_LIMIT_MS)) continue;
      if (!running && !meta.pausedAt && oscManager.getState() !== "stopped") continue;
      log.info(`Ending abandoned stream ${id} (quiet for ${Math.round(quietMs / 1000)}s)`);
      if (meta.pausedAt) oscManager.pausedStreamEnded();
      else oscManager.streamEnded();
      await endStream(id, meta, log, "cleanup");
      if (listed.has(id)) deleteProcessSoon(id, log);
    }

    if (running) oscManager.syncActiveCount(activeStreamCount() + unclaimed);

    // Remove stopped metadata older than TTL
    const now = Date.now();
    for (const [streamId, meta] of streamMeta) {
      if (meta.stoppedAt && now - new Date(meta.stoppedAt).getTime() > config.STOPPED_TTL_MS) {
        streamMeta.delete(streamId);
        clipsByStream.delete(streamId);
        forgetLivePicture(streamId);
      }
    }
  } catch (err) {
    log.error(err, "Cleanup error");
  }
}
