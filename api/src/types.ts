import type { GraphicChoice } from "./graphics.js";

export interface StreamInfo {
  id: string;
  /** Identifies this particular start on the stream, including a rejoin (#307). */
  joinId: string;
  name: string;
  rtmpUrl: string;
  hlsUrl: string;
  createdAt: string;
  /** The teams as the recording's card shows them, so the camera asks for the result with the same names. */
  homeTeam?: string;
  awayTeam?: string;
  /** The match the recording belongs to (ABL-048). */
  matchId?: string;
  /** The recording part the camera sends to now (#261). */
  partNumber?: number;
  /** Set when the camera came back to a stream that was still on (#261). */
  resumed?: true;
}

export interface StreamPublicInfo {
  id: string;
  name: string;
  hlsUrl: string;
  /** DVR playlist URL — serves all collected segments for catch-up playback */
  dvrUrl?: string;
  createdAt: string;
  status: "live" | "waiting" | "stopped" | "paused";
  /**
   * Set only on a stopped stream the camera ended on purpose: the match is
   * over ("SLUT"). A stopped stream without it was cut off ("AVBRUTEN") (#183).
   */
  ended?: true;
  /** Set only when status is "paused" */
  pauseType?: "period" | "timeout";
  /** Current match period (1-based) */
  period?: number;
  /**
   * Set only during a period break: the sponsor clips it shows, counted among
   * period breaks only. The 1st–3rd are p1–p3, every one after that ot (#95).
   */
  sponsorSurface?: "p1" | "p2" | "p3" | "ot";
  viewers: number;
  /** A recent frame of the stream, behind the viewer PIN (ABL-045). */
  posterUrl?: string;
  /** The match the stream belongs to (ABL-048). Missing on streams started before it. */
  matchId?: string;
  /** The teams as recorded, own team first (ABL-049). Missing on streams started before it. */
  homeTeam?: string;
  awayTeam?: string;
}

export interface CreateStreamBody {
  name: string;
  deviceId?: string;
  opponent?: string;
  team?: string;
  /** A match from the schedule (ABL-048). Its teams and venue then win over team and opponent. */
  matchId?: string;
  /** "Fortsätt matchen": go back to this stream if it is still on (#261). */
  resumeStreamId?: string;
  cameraGraphics?: boolean;
  cameraTheme?: string | null;
}

export interface RestreamerProcess {
  id: string;
  reference: string;
  created_at?: number; // Unix timestamp (seconds) from Restreamer
  config: {
    id: string;
    input: { id: string; address: string; options: string[] }[];
    output: { id: string; address: string; options: string[] }[];
    autostart: boolean;
    reconnect: boolean;
    reconnect_delay_seconds: number;
    stale_timeout_seconds: number;
  };
  state?: {
    exec: string; // "running" | "finished" | "failed"
    runtime_seconds: number;
  };
  metadata?: Record<string, unknown>;
}

export interface HighlightClip {
  id: string;
  streamId: string;
  hlsUrl: string;
  mp4Url?: string;
  thumbnailUrl?: string;
  durationSeconds: number;
  createdAt: string;
  label?: string;
  /**
   * The clip's first segment, named as in the match recording (e.g. "p2_abc_00123.ts"),
   * so the replay can mark where the clip starts. Missing on clips made before ABL-046.
   */
  startSegment?: string;
  /** The star press's own id, from the camera. The same press never makes two clips (#267). */
  clientId?: string;
  /** When the star was pressed (ISO), by the camera's clock. */
  pressedAt?: string;
}

/** Picture that is missing from a recording, and was not a pause (#263). */
export interface RecordingGap {
  /** File name of the first segment after the gap. */
  before: string;
  /** The recording that segment is in; left out for the film's first recording. */
  recording?: string;
  /** How many seconds are missing, rounded. */
  seconds: number;
  /** When the picture was lost (ISO). */
  startedAt: string;
}

/** A pause in a recording. `n` names its segments in the stitched playlist: pause{n}_seg_*.ts. */
export interface RecordedPause {
  n: number;
  type: "period" | "timeout";
  /** When the pause began and ended (ISO). Missing on older recordings. */
  at?: string;
  resumedAt?: string;
  /** In the public API, the recording of a film it is in; left out for the first. */
  recording?: string;
}

/**
 * The final score of a recorded match. `home` is the club's own team
 * (`homeTeam`) and `away` the opponent, wherever the match was played.
 */
export interface MatchResult {
  home: number;
  away: number;
  /** Who set it: the camera right after the match, or the admin afterwards. */
  setBy: "camera" | "admin";
  setAt: string;
}

export interface VodEntry {
  id: string;
  matchTitle: string;
  location: string;
  homeTeam: string;
  awayTeam: string;
  matchDate: string;
  cameraName: string;
  hlsUrl: string;
  createdAt: string;
  stoppedAt?: string;
  durationSeconds?: number;
  result?: MatchResult;
  /** The highlight the admin chose as the match's cover (ABL-045). */
  coverClipId?: string;
  /** A frame of the recording is stored as <id>/cover.jpg (ABL-045). */
  frameCover?: boolean;
  /** Every pause in order, so the replay can tell period breaks from timeouts. Missing on older recordings. */
  pauses?: RecordedPause[];
  /** The match in the schedule (ABL-048). Missing on recordings made before it. */
  matchId?: string;
  /** The camera that filmed it: its paired id, else "app:<deviceId>" (#264). */
  cameraId?: string;
  /** The first recording of the film this one continues (#264). */
  continues?: string;
  /** Where picture is missing, in order (#263). */
  gaps?: RecordingGap[];
  /** Its replay is made from this local recording of the camera's, since then (#292). */
  localRecording?: { id: string; at: string };
  /** The theme and package version locked when filming began. */
  graphics?: GraphicChoice;
}
