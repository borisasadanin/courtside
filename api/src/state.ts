/**
 * Shared in-memory state — imported by route modules.
 */
import { availableParallelism, loadavg } from "node:os";
import { RestreamerClient } from "./restreamer.js";
import { OscInstanceManager } from "./osc-manager.js";
import { MinioClient } from "./minio.js";
import { DeviceRegistry } from "./devices.js";
import { TeamRegistry, type ViewerSharing } from "./teams.js";
import { MatchSchedule } from "./matches.js";
import { GuestSpaces } from "./guest-spaces.js";
import { SponsorRegistry } from "./sponsors.js";
import { SponsorTranscodeQueue } from "./sponsor-transcode.js";
import { scaleLogo } from "./sponsor-logo.js";
import { SponsorStats } from "./sponsor-stats.js";
import { CouponStore } from "./coupons.js";
import { PendingClips } from "./pending-clips.js";
import { DeletedMarks } from "./deleted-marks.js";
import { Recordings } from "./recordings.js";
import { defaultAwayTeam, defaultHomeTeam } from "./club-config.js";
import { isPrivateRecording, refuseOnAir } from "./viewer-app/privacy.js";
import type { SecretNames } from "./viewer-app/secret-names.js";
import type { SegmentCollector } from "./segment-collector.js";
import type { HighlightClip, RecordedPause } from "./types.js";

/** Why a stream is paused. Only a period break starts a new period. */
export type PauseType = "period" | "timeout";

export const PAUSE_TYPES: readonly PauseType[] = ["period", "timeout"];

export interface StreamMeta {
  name: string;
  createdAt: string;
  stoppedAt?: string;
  /**
   * Who ended the stream: the camera's stop (the match was ended) or cleanup
   * (the camera went quiet, so the stream was cut off). Set with stoppedAt (#183).
   */
  endedBy?: "camera" | "cleanup";
  deviceId?: string;
  /** The camera, as on its recording: the paired device's id, else "app:<deviceId>" (#264). */
  cameraId?: string;
  /** The first recording of the film this one continues (#264). */
  continues?: string;
  wasLive?: boolean;
  /** ISO timestamp when stream was paused (undefined = not paused) */
  pausedAt?: string;
  /** Which kind of pause is in progress (undefined = not paused) */
  pauseType?: PauseType;
  /** Current recording part number (starts at 1, increments on each resume) */
  partNumber: number;
  /** ISO timestamp of the last resume, until the stream is seen live again (for timing) */
  resumedAt?: string;
  /** Match period (starts at 1, increments only on resume after a period break) */
  periodNumber: number;
  /** List of completed part numbers (for playlist stitching on stop) */
  completedParts: number[];
  /** Every pause so far with its type, copied to the VOD entry for the replay */
  pauses?: RecordedPause[];
  /** The match in the schedule this stream records (ABL-048) */
  matchId?: string;
  /** The teams as recorded, for a live card when the schedule cannot be read (ABL-049) */
  homeTeam?: string;
  awayTeam?: string;
  /**
   * When the camera last asked about this stream (ms since epoch). The app
   * polls its stream every ten seconds while it is open, so a camera that is
   * still trying to reconnect keeps its stream from being cleaned up.
   */
  cameraSeenAt?: number;
  /**
   * When the camera last started or came back to this stream (ISO). A stop or
   * pause it queued before that, and sends with its `at`, is from before an app
   * restart and must not end what it has just resumed.
   */
  joinedAt?: string;
  /** The last successful start; survives a server restart with the stream (#307). */
  joinId?: string;
  /** When the Restreamer process was last seen running (ms since epoch). */
  lastRunningAt?: number;
  /**
   * A private team's match (viewer-app/privacy.ts): it can be watched live and
   * nothing of it is kept. Decided when the stream starts, and stands until it ends.
   */
  liveOnly?: true;
  /** What a private match is called at Restreamer (viewer-app/secret-names.ts). Never sent to anyone. */
  secret?: SecretNames;
  /** What is decided about showing it in the viewer app, when it is of no match in the schedule. */
  viewerSharing?: ViewerSharing;
  viewerSharingBy?: Record<string, ViewerSharing>;
}

/** In-memory stream metadata */
export const streamMeta = new Map<string, StreamMeta>();

/** Active segment collectors — one per recording stream */
export const collectors = new Map<string, SegmentCollector>();

/** In-memory highlight clips per stream */
export const clipsByStream = new Map<string, HighlightClip[]>();

/**
 * Service singletons — set once at startup by index.ts.
 * Route modules import these references.
 */
export let restreamer: RestreamerClient;
export let minio: MinioClient;
export let oscManager: OscInstanceManager;
/** Registry of paired cameras — see devices.ts. */
export let devices: DeviceRegistry;
/** The club's teams and their opponents — see teams.ts. */
export let teams: TeamRegistry;
/** The club's matches — see matches.ts. */
export let matches: MatchSchedule;
/** The opponents' highlights, one space per match — see guest-spaces.ts. */
export let guestSpaces: GuestSpaces;

/** The club's sponsors and their clips — see sponsors.ts. */
export let sponsors: SponsorRegistry;
/** Transcodes uploaded sponsor clips one at a time — see sponsor-transcode.ts. */
export let sponsorQueue: SponsorTranscodeQueue;
/** What viewers saw of the sponsors, counted per match — see sponsor-stats.ts. */
export let sponsorStats: SponsorStats;
/** The offers' coupons — see coupons.ts (#207). */
export let coupons: CouponStore;

/** Highlights waiting for their picture — see pending-clips.ts (#267). */
export let pendingClips: PendingClips;
/** Matches and clips deleted on purpose — see deleted-marks.ts. */
export let deletedMarks: DeletedMarks;
/** The cameras' local recordings, on their way to becoming replays — see recordings.ts (#285). */
export let recordings: Recordings;

export function initServices(r: RestreamerClient, m: MinioClient, o: OscInstanceManager): void {
  restreamer = r;
  minio = m;
  oscManager = o;
  devices = new DeviceRegistry(m);
  teams = new TeamRegistry(m);
  matches = new MatchSchedule(m, teams, () => streamMeta, refuseOnAir);
  guestSpaces = new GuestSpaces(m);
  sponsors = new SponsorRegistry(m, { teams, scaleLogo });
  sponsorQueue = new SponsorTranscodeQueue(sponsors, m, {
    info: (msg) => console.log(msg),
    warn: (obj, msg) => console.warn(msg, obj),
  });
  sponsorStats = new SponsorStats({
    storage: m,
    seasonStart: () => sponsors.snapshot().seasonStart,
    log: { warn: (obj, msg) => console.warn(msg, obj) },
  });
  coupons = new CouponStore(m);
  pendingClips = new PendingClips(m);
  deletedMarks = new DeletedMarks(m);
  recordings = new Recordings({
    storage: m, pendingClips, deletedMarks, guestSpaces, matches,
    isPrivate: ({ streamIds, matchId, team, opponent }) =>
      isPrivateRecording({ streamIds, matchId, homeTeam: team || defaultHomeTeam, awayTeam: opponent || defaultAwayTeam }),
    streams: streamMeta, liveClips: clipsByStream, log: console, now: () => Date.now(),
    // A broadcast that is on, or a machine with more to do than it can: sponsor
    // films, highlights being cut, or whatever else runs beside the platform.
    busy: () => collectors.size > 0 || [...streamMeta.values()].some((m) => m.liveOnly && !m.stoppedAt && !m.pausedAt) || loadavg()[0] > availableParallelism(),
  });
}
