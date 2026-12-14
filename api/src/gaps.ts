/**
 * Where picture is missing from a recording (#263).
 *
 * Nothing says so directly: the collector only notes when each segment was
 * saved and how long it is. Between camera and storage lies a delay that is
 * about the same all through a match, so from one segment to the next the clock
 * should move by the segment's own length. What it moves beyond that is
 * picture nobody has.
 *
 * One late segment is not a hole. A slow upload, a stalled network or a server
 * restart makes `savedAt` jump, and then the segments that waited arrive all at
 * once and the clock is caught up again. So a hole counts only as far as the
 * segments after it never catch up. After a server restart that gives the
 * right answer both ways: what Restreamer still had is fetched late and is no
 * hole, what it had already dropped is missing from the film and is one.
 *
 * A pause is not a gap, and neither is the camera being away during one. But
 * picture lost before the pause was pressed is, and after the resume.
 *
 * Pure functions: films.ts reads the timelines and stores what is found here.
 */
import type { RecordingGap } from "./types.js";

/** Shorter holes are not worth telling anyone about. */
export const MIN_GAP_MS = 5_000;

/**
 * What passes between a resume and the first picture when all is well: the
 * camera connects again and the first segment is made.
 */
export const RESUME_ALLOWANCE_MS = 10_000;

/** How many segments back to look for the delay as it was before a hole. */
const LOOK_BACK = 5;

/** Holes with less picture than this between them are one interruption. */
const MERGE_WITHIN_MS = 10_000;

/** A segment as the collector checkpoints it. */
export interface TimelineSegment {
  filename: string;
  duration: number;
  /** When it was saved (ms since epoch). */
  savedAt: number;
}

/** One part of a recording: the picture between two pauses. */
export interface TimelinePart {
  /** The recording's id, and the part's number in it. */
  recording: string;
  n: number;
  segments: TimelineSegment[];
  /** When filming it began: the stream was created, or resume was pressed (ms). */
  startedAt?: number;
  /** When the pause that ended it was pressed (ms); null when it was paused at a time nobody noted. */
  pausedAt?: number | null;
  /** When filming it ended, by a pause or a stop (ms). Missing while it is on. */
  endedAt?: number;
  /** Whether its recording has a pause card after it (pause<n>_seg_00000.ts). */
  pauseCard: boolean;
}

/** Storage names a segment after its part. */
export function segmentName(part: Pick<TimelinePart, "n">, seg: Pick<TimelineSegment, "filename">): string {
  return `p${part.n}_${seg.filename}`;
}

export function pauseCardName(n: number): string {
  return `pause${n}_seg_00000.ts`;
}

/** The holes inside one part: the segment each one is before, and its length. */
export function holesIn(segments: TimelineSegment[]): { index: number; ms: number }[] {
  // How far behind the picture the clock is at each segment. A constant, but
  // for lateness that goes away again and holes that do not.
  const behind: number[] = [];
  let length = 0;
  for (const s of segments) {
    length += s.duration * 1000;
    behind.push(s.savedAt - length);
  }
  // The least it ever is from here on: lateness is gone, holes are left.
  const settled = [...behind];
  for (let i = settled.length - 2; i >= 0; i--) settled[i] = Math.min(settled[i], settled[i + 1]);

  const holes: { index: number; ms: number }[] = [];
  let since = 0;
  for (let i = 1; i < segments.length; i++) {
    const before = Math.min(...behind.slice(Math.max(since, i - LOOK_BACK), i));
    const ms = settled[i] - before;
    if (ms < MIN_GAP_MS) continue;
    since = i;
    const last = holes.at(-1);
    const between = last ? segments.slice(last.index, i).reduce((sum, s) => sum + s.duration * 1000, 0) : Infinity;
    if (last && between < MERGE_WITHIN_MS) {
      // The last picture before a drop often crawls in, which looks like a
      // small hole just before the real one.
      if (ms > last.ms) last.index = i;
      last.ms += ms;
    } else {
      holes.push({ index: i, ms });
    }
  }
  return holes;
}

/** A gap and the recording its `before` is in. */
export type FoundGap = RecordingGap & { recording: string };

/**
 * Every gap in a film, from its parts in order. Parts without picture may be
 * among them: what they say about pauses still counts.
 */
export function findGaps(parts: TimelinePart[]): FoundGap[] {
  const found: { recording: string; before: string; ms: number; at: number }[] = [];
  /** The part the last picture is in, and what has been filmed without picture since. */
  let previous: TimelinePart | null = null;
  let since: TimelinePart[] = [];

  for (const part of parts) {
    if (part.segments.length === 0) {
      since.push(part);
      continue;
    }
    const first = { recording: part.recording, before: segmentName(part, part.segments[0]) };
    if (previous) found.push(...between(previous, since, part, first));
    for (const { index, ms } of holesIn(part.segments)) {
      found.push({
        recording: part.recording,
        before: segmentName(part, part.segments[index]),
        ms,
        at: part.segments[index - 1].savedAt,
      });
    }
    previous = part;
    since = [];
  }
  return found.map(({ ms, at, ...where }) => ({ ...where, seconds: Math.round(ms / 1000), startedAt: new Date(at).toISOString() }));
}

/** The gaps between the last picture of one part and the first of a later one. */
function between(
  previous: TimelinePart,
  empty: TimelinePart[],
  next: TimelinePart,
  first: { recording: string; before: string },
): { recording: string; before: string; ms: number; at: number }[] {
  const last = previous.segments[previous.segments.length - 1];
  const start = next.segments[0].savedAt - next.segments[0].duration * 1000;
  const filmed = [previous, ...empty];

  // No pause: the delay is the same on both sides and cancels out.
  if (filmed.every((p) => p.pausedAt === undefined)) {
    const ms = start - last.savedAt;
    return ms >= MIN_GAP_MS ? [{ ...first, ms, at: last.savedAt }] : [];
  }

  const gaps: { recording: string; before: string; ms: number; at: number }[] = [];
  let onNext = 0;
  let onNextAt: number | undefined;
  const addToNext = (ms: number, at: number) => {
    onNext += ms;
    onNextAt ??= at;
  };

  // Follow the time filming was on, from the last picture to the next.
  let from: number | null = last.savedAt;
  /** What is normal to be without: the next segment, or the start after a resume. */
  let allowance = last.duration * 1000;
  for (let i = 0; i < filmed.length; i++) {
    const { pausedAt } = filmed[i];
    if (pausedAt === undefined) continue; // a new recording straight after: still the same stretch
    if (pausedAt !== null && from !== null) {
      const ms = pausedAt - from;
      if (ms - allowance >= MIN_GAP_MS) {
        // Before the pause card, when the recording has one there.
        const p = filmed[i];
        if (p.pauseCard) gaps.push({ recording: p.recording, before: pauseCardName(p.n), ms, at: from });
        else addToNext(ms, from);
      }
    }
    from = (filmed[i + 1] ?? next).startedAt ?? null;
    allowance = RESUME_ALLOWANCE_MS;
  }
  if (from !== null && start - from - allowance >= MIN_GAP_MS) addToNext(start - from, from);

  if (onNextAt !== undefined) gaps.push({ ...first, ms: onNext, at: onNextAt });
  return gaps;
}
