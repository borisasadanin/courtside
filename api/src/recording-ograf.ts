import type { Manifest, ManifestEvent } from "./recording-manifest.js";
import type { SegmentScoreboard } from "./scoreboard.js";

/** A repackaged piece's actual interval on its phone part's timeline. */
export interface GraphicSegment {
  file: string;
  recording: string;
  part: number;
  offset: number;
  duration: number;
}

/** Map only explicit phone positions. Intervals are half-open, so a missing
 * piece cannot move an event to the next available picture. */
export function graphicAnchors(manifest: Manifest, segments: GraphicSegment[]): Map<string, [number, number][]> {
  const result = new Map<string, [number, number][]>();
  for (const event of manifest.events) {
    if (event.type !== "graphic" || event.part === undefined || event.offset === undefined ||
        !manifest.matchId || event.graphic.matchId !== manifest.matchId) continue;
    const matches = segments.filter(s => s.part === event.part && Number.isFinite(s.offset) &&
      Number.isFinite(s.duration) && s.duration > 0 && event.offset! >= s.offset && event.offset! < s.offset + s.duration);
    // Ambiguous overlapping intervals are not a trustworthy mapping.
    if (matches.length !== 1) continue;
    const segment = matches[0];
    const key = `${segment.recording}/${segment.file}`;
    const anchors = result.get(key) ?? [];
    anchors.push([event.offset - segment.offset, event.graphic.matchTimeMs]);
    result.set(key, anchors);
  }
  for (const anchors of result.values()) anchors.sort((a, b) => a[0] - b[0]);
  return result;
}

/** Rebuild a segment sidecar from phone samples when its video had no SEI. */
export function recordedScoreboards(manifest: Manifest, segments: GraphicSegment[]): Map<string, SegmentScoreboard> {
  const result = new Map<string, SegmentScoreboard>();
  if (!manifest.matchId) return result;
  const byPart = new Map<number, Extract<ManifestEvent, { type: "piReading" }>[]>();
  for (const event of manifest.events) {
    if (event.type !== "piReading") continue;
    const readings = byPart.get(event.part) ?? [];
    readings.push(event);
    byPart.set(event.part, readings);
  }
  for (const readings of byPart.values()) readings.sort((a, b) => a.offset - b.offset);

  for (const segment of segments) {
    const readings = byPart.get(segment.part);
    if (!readings) continue;
    const start = segment.offset;
    const end = start + segment.duration;
    const first = readings.findIndex(event => event.offset >= start - 1);
    if (first < 0) continue;
    const matchAnchors: NonNullable<SegmentScoreboard["matchAnchors"]> = [];
    const record: SegmentScoreboard = { file: segment.file, last: 0, changes: [], matchAnchors };
    for (let i = first; i < readings.length && readings[i].offset < end; i++) {
      const { offset, reading } = readings[i];
      const at = Math.round((offset - start) * 1000) / 1000;
      const clock = reading.clock;
      record.last = at;
      matchAnchors.push([at, reading.matchTimeMs]);
      record.changes.push([at, "synced", true], [at, "own", reading.own], [at, "opponent", reading.opponent],
        [at, "period", reading.period], [at, "clock", clock ? [clock[0], clock[1], clock[2], at - clock[3] / 1000] : null]);
    }
    if (record.changes.length) result.set(`${segment.recording}/${segment.file}`, record);
  }
  return result;
}
