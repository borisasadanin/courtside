/**
 * The manifest of a phone's local recording (docs/local-recording.md, section 3):
 * its shape, the strict reading of one from outside, and what follows from it
 * alone, like which files there are and which of them hold the highlights.
 *
 * Everything here comes from a phone. Nothing in it is trusted: ids and sizes
 * are checked, texts are cut, unknown fields are dropped, and file names are
 * never used from a request, only made from numbers (see filesOf).
 */
import { isMatchDate } from "./matches.js";

export const QUALITIES = ["low", "medium", "high"] as const;
export type Quality = (typeof QUALITIES)[number];

export const MAX_PIECES = 5_000;
export const MAX_PARTS = 500;
export const MAX_EVENTS = 5_000;
export const MAX_STREAMS = 50;
/** A piece is about 10 s; at 5 Mbit/s that is 6 MB. */
export const MAX_PIECE_BYTES = 64 * 1024 * 1024;
export const MAX_INIT_BYTES = 1024 * 1024;
export const MAX_TOTAL_BYTES = 40 * 1024 ** 3;
const MAX_PIECE_SECONDS = 60;
/** Longer than any match, and than what MAX_PIECES pieces hold. */
const MAX_PART_SECONDS = 24 * 60 * 60;
const MAX_TEXT = 80;
/** A multi-hour local recording also has periodic scoreboard samples. */
const MAX_EVENTS_WITH_SCOREBOARD = 12_000;

export interface ManifestPiece {
  n: number;
  /** Seconds from the start of the part. */
  start: number;
  duration: number;
  bytes: number;
}

export interface ManifestPart {
  n: number;
  /** The moment of the part's time 0, by the phone's clock. */
  startedAt: string;
  quality: Quality;
  bitrate: number;
  initBytes: number;
  pieces: ManifestPiece[];
  ended?: string;
}

interface EventBase {
  id: string;
  at: string;
}
export interface ManifestPiReading {
  matchTimeMs: number;
  own: number | null;
  opponent: number | null;
  period: number | null;
  clock: [number, -1 | 0 | 1, 1 | 10 | 100, number] | null;
}
export type ManifestEvent = EventBase & (
  | { type: "clip"; team: "own" | "opponent"; label?: string; part?: number; offset?: number }
  | { type: "pause"; pauseType: "period" | "timeout" }
  | { type: "resume" }
  | { type: "result"; home: number; away: number }
  | { type: "live"; streamId: string }
  | { type: "drop" }
  | { type: "reduced" }
  | { type: "graphic"; part?: number; offset?: number; graphic: { matchId: string; matchTimeMs: number } }
  | { type: "piReading"; part: number; offset: number; reading: ManifestPiReading }
);
export type ClipEvent = Extract<ManifestEvent, { type: "clip" }>;

export interface Manifest {
  version: 1;
  recordingId: string;
  sentAt: string;
  final: boolean;
  mode: "live" | "local";
  streamIds: string[];
  matchId?: string;
  cameraName: string;
  team: string;
  opponent: string;
  matchDate: string;
  startedAt: string;
  endedAt?: string;
  parts: ManifestPart[];
  events: ManifestEvent[];
  liveQuality: Quality | null;
}

/** A manifest that cannot be used. The message says which field, for the app's log. */
export class ManifestError extends Error {}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Whether this is a recording's id: a UUID in lower case, so also safe in a storage key. */
export function isRecordingId(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

function bad(field: string): never {
  throw new ManifestError(`Fel i listan över inspelningen: ${field}`);
}

function object(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) bad(field);
  return value as Record<string, unknown>;
}

function list(value: unknown, max: number, field: string): unknown[] {
  if (!Array.isArray(value) || value.length > max) bad(field);
  return value;
}

function whole(value: unknown, min: number, max: number, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) bad(field);
  return value;
}

function seconds(value: unknown, max: number, field: string): number {
  // A hair below zero is rounding on the phone.
  if (typeof value !== "number" || !Number.isFinite(value) || value < -1 || value > max) bad(field);
  return Math.max(0, value);
}

function moment(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length > 40 || !/^\d{4}-\d{2}-\d{2}T/.test(value)) bad(field);
  const t = Date.parse(value);
  if (!Number.isFinite(t)) bad(field);
  return new Date(t).toISOString();
}

/** A text as typed on the phone: one line, cut to a sane length. */
function text(value: unknown): string {
  return typeof value === "string" ? value.replace(/[\s\p{Cc}]+/gu, " ").trim().slice(0, MAX_TEXT).trim() : "";
}

function parsePart(raw: unknown, i: number): ManifestPart {
  const p = object(raw, `parts[${i}]`);
  const pieces = list(p.pieces, MAX_PIECES, `parts[${i}].pieces`).map((rawPiece, j) => {
    const at = `parts[${i}].pieces[${j}]`;
    const piece = object(rawPiece, at);
    return {
      n: whole(piece.n, 1, 99_999, `${at}.n`),
      start: seconds(piece.start, MAX_PART_SECONDS, `${at}.start`),
      duration: seconds(piece.duration, MAX_PIECE_SECONDS, `${at}.duration`),
      bytes: whole(piece.bytes, 1, MAX_PIECE_BYTES, `${at}.bytes`),
    };
  });
  for (let j = 1; j < pieces.length; j++) {
    if (pieces[j].n <= pieces[j - 1].n || pieces[j].start < pieces[j - 1].start) bad(`parts[${i}].pieces[${j}] i fel ordning`);
  }
  if (!QUALITIES.includes(p.quality as Quality)) bad(`parts[${i}].quality`);
  return {
    n: whole(p.n, 1, MAX_PARTS, `parts[${i}].n`),
    startedAt: moment(p.startedAt, `parts[${i}].startedAt`),
    quality: p.quality as Quality,
    bitrate: typeof p.bitrate === "number" && Number.isFinite(p.bitrate) ? Math.max(0, Math.round(p.bitrate)) : 0,
    // A part that was cut off before its first piece has neither header nor pieces.
    initBytes: whole(p.initBytes, pieces.length > 0 ? 1 : 0, MAX_INIT_BYTES, `parts[${i}].initBytes`),
    pieces,
    ...(typeof p.ended === "string" && /^[a-z]{1,20}$/.test(p.ended) && { ended: p.ended }),
  };
}

function parseEvent(raw: unknown, i: number): ManifestEvent | null {
  const at = `events[${i}]`;
  const e = object(raw, at);
  // Pi diagnostics use a local composite id. Only samples with verified match
  // time and a position in the uploaded video can contribute to a sidecar.
  if (e.type === "piLost") return null;
  if (e.type === "piReading") {
    const r = (e.piReading ?? {}) as Record<string, unknown>;
    if (typeof e.id !== "string" || !/^[-\w:.]{1,200}$/.test(e.id) ||
        e.part == null || e.offset == null || !Number.isSafeInteger(r.matchTimeMs) || Number(r.matchTimeMs) < 0) return null;
    const number = (v: unknown, min: number, max: number) =>
      typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : null;
    const clock = number(r.clockHundredths, 0, 600_000);
    const age = number(r.clockAgeMs, 0, 1_000_000_000);
    const dir = r.clockDirection, step = r.clockStep;
    return {
      type: "piReading", id: e.id, at: moment(e.at, `${at}.at`),
      part: whole(e.part, 1, MAX_PARTS, `${at}.part`),
      offset: seconds(e.offset, MAX_PART_SECONDS, `${at}.offset`),
      reading: {
        matchTimeMs: r.matchTimeMs as number, own: number(r.home, 0, 999), opponent: number(r.away, 0, 999),
        period: number(r.period, 1, 99),
        clock: clock !== null && age !== null && (dir === -1 || dir === 0 || dir === 1) &&
          (step === 1 || step === 10 || step === 100) ? [clock, dir, step, age] : null,
      },
    };
  }
  if (typeof e.id !== "string" || !ID.test(e.id)) bad(`${at}.id`);
  const base = { id: e.id, at: moment(e.at, `${at}.at`) };
  switch (e.type) {
    case "graphic": {
      const g = object(e.graphic, `${at}.graphic`);
      if (typeof g.matchId !== "string" || !ID.test(g.matchId)) bad(`${at}.graphic.matchId`);
      const placed = e.part != null && e.offset != null;
      return { ...base, type: "graphic", graphic: { matchId: g.matchId, matchTimeMs: whole(g.matchTimeMs, 0, Number.MAX_SAFE_INTEGER, `${at}.graphic.matchTimeMs`) },
        ...(placed && { part: whole(e.part, 1, MAX_PARTS, `${at}.part`), offset: seconds(e.offset, MAX_PART_SECONDS, `${at}.offset`) }) };
    }
    case "clip": {
      const label = text(e.label);
      const placed = e.part !== undefined && e.part !== null && e.offset !== undefined && e.offset !== null;
      return {
        ...base,
        type: "clip",
        // Left out, as when a star is pressed in an app that knows only one team.
        team: e.team === undefined || e.team === null || e.team === "own" ? "own" : e.team === "opponent" ? "opponent" : bad(`${at}.team`),
        ...(label && { label }),
        ...(placed && {
          part: whole(e.part, 1, MAX_PARTS, `${at}.part`),
          offset: seconds(e.offset, MAX_PART_SECONDS, `${at}.offset`),
        }),
      };
    }
    case "pause":
      return { ...base, type: "pause", pauseType: e.pauseType === "timeout" ? "timeout" : "period" };
    case "result":
      return { ...base, type: "result", home: whole(e.home, 0, 999, `${at}.home`), away: whole(e.away, 0, 999, `${at}.away`) };
    case "live":
      if (typeof e.streamId !== "string" || !ID.test(e.streamId)) bad(`${at}.streamId`);
      return { ...base, type: "live", streamId: e.streamId };
    case "resume":
    case "drop":
    case "reduced":
      return { ...base, type: e.type };
    default:
      // A newer app may note things this platform does not know of.
      return null;
  }
}

/** Read a manifest from a request. Throws ManifestError when anything in it is wrong. */
export function parseManifest(raw: unknown): Manifest {
  const m = object(raw, "manifestet");
  if (m.version !== 1) bad("version");
  if (!isRecordingId(m.recordingId)) bad("recordingId");
  if (typeof m.final !== "boolean") bad("final");
  if (m.mode !== "live" && m.mode !== "local") bad("mode");
  const streamIds = list(m.streamIds, MAX_STREAMS, "streamIds").map((id) => {
    if (typeof id !== "string" || !ID.test(id)) bad("streamIds");
    return id;
  });
  if (m.matchId !== undefined && m.matchId !== null && m.matchId !== "" && (typeof m.matchId !== "string" || !ID.test(m.matchId))) bad("matchId");
  if (!isMatchDate(m.matchDate)) bad("matchDate");
  if (m.liveQuality !== undefined && m.liveQuality !== null && !QUALITIES.includes(m.liveQuality as Quality)) bad("liveQuality");

  const parts = list(m.parts, MAX_PARTS, "parts").map(parsePart);
  if (new Set(parts.map((p) => p.n)).size !== parts.length) bad("parts: samma nummer två gånger");
  parts.sort((a, b) => a.n - b.n);
  if (parts.reduce((sum, p) => sum + p.pieces.length, 0) > MAX_PIECES) bad("för många bitar");

  const events = list(m.events, MAX_EVENTS_WITH_SCOREBOARD, "events").map(parseEvent).filter((e) => e !== null);
  if (events.filter(e => e.type !== "piReading").length > MAX_EVENTS) bad("för många händelser");
  const seen = new Set<string>();

  const manifest: Manifest = {
    version: 1,
    recordingId: m.recordingId,
    sentAt: moment(m.sentAt, "sentAt"),
    final: m.final,
    mode: m.mode,
    streamIds: [...new Set(streamIds)],
    ...(typeof m.matchId === "string" && m.matchId && { matchId: m.matchId }),
    cameraName: text(m.cameraName),
    team: text(m.team),
    opponent: text(m.opponent),
    matchDate: m.matchDate,
    startedAt: moment(m.startedAt, "startedAt"),
    ...(m.endedAt !== undefined && m.endedAt !== null && { endedAt: moment(m.endedAt, "endedAt") }),
    parts,
    events: events
      .filter((e) => !seen.has(`${e.type}:${e.id}`) && seen.add(`${e.type}:${e.id}`))
      .sort((a, b) => Date.parse(a.at) - Date.parse(b.at)),
    liveQuality: (m.liveQuality as Quality | null | undefined) ?? null,
  };
  if (totalBytes(manifest) > MAX_TOTAL_BYTES) bad("för stor");
  return manifest;
}

// --- Files ---

/** The name of a part's header, and of a piece, as the phone and the API write them. */
export function initName(part: number): string {
  return `p${part}/init.mp4`;
}
export function pieceName(part: number, piece: number): string {
  return `p${part}/${String(piece).padStart(5, "0")}.m4s`;
}

/** Every file of the recording with its size, in playing order. The only names a phone may upload. */
export function filesOf(manifest: Manifest): Map<string, number> {
  const files = new Map<string, number>();
  for (const part of manifest.parts) {
    if (part.pieces.length === 0) continue;
    files.set(initName(part.n), part.initBytes);
    for (const piece of part.pieces) files.set(pieceName(part.n, piece.n), piece.bytes);
  }
  return files;
}

export function totalBytes(manifest: Manifest): number {
  let sum = 0;
  for (const bytes of filesOf(manifest).values()) sum += bytes;
  return sum;
}

// --- Moments ---

/** Where in the recording a press was, or null when nothing was being recorded then. */
export function placeOf(manifest: Manifest, event: ClipEvent): { part: number; offset: number } | null {
  if (event.part !== undefined && event.offset !== undefined) {
    return manifest.parts.some((p) => p.n === event.part) ? { part: event.part, offset: event.offset } : null;
  }
  for (const part of manifest.parts) {
    const offset = (Date.parse(event.at) - Date.parse(part.startedAt)) / 1000;
    const last = part.pieces.at(-1);
    if (last && offset >= 0 && offset <= last.start + last.duration) return { part: part.n, offset };
  }
  return null;
}

/** Picture needed before and after a press, with room for where the segments happen to be cut. */
const BEFORE_SECONDS = 10;
const AFTER_SECONDS = 6;

/** The files the highlights are cut from, each with its part's header first. */
export function highlightFiles(manifest: Manifest): string[] {
  const files = new Set<string>();
  for (const event of manifest.events) {
    if (event.type !== "clip") continue;
    const place = placeOf(manifest, event);
    const part = place && manifest.parts.find((p) => p.n === place.part);
    if (!part) continue;
    const from = place.offset - BEFORE_SECONDS;
    // Early in a part there is less before the press, and the clip takes more after it.
    const to = Math.max(place.offset + AFTER_SECONDS, BEFORE_SECONDS + 2);
    for (const piece of part.pieces) {
      if (piece.start + piece.duration <= from || piece.start >= to) continue;
      files.add(initName(part.n));
      files.add(pieceName(part.n, piece.n));
    }
  }
  return [...files];
}
