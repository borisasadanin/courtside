import type { Manifest } from "./recording-manifest.js";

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
