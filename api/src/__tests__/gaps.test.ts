/**
 * Where picture is missing (#263). What matters: a lost connection is found
 * and measured, and a pause, a slow upload or a server restart is not one.
 */
import { describe, it, expect } from "vitest";
import { findGaps, holesIn, type TimelinePart, type TimelineSegment } from "../gaps.js";

const T0 = Date.parse("2026-12-12T12:00:00.000Z");
const at = (s: number) => T0 + s * 1000;

/** Segments of two seconds, saved on time from `from` to `to` (seconds), numbered from `first`. */
function segs(from: number, to: number, prefix = "", first = 0): TimelineSegment[] {
  return Array.from({ length: (to - from) / 2 }, (_, i) => ({
    filename: `${prefix}seg_${String(first + i).padStart(5, "0")}.ts`, duration: 2, savedAt: at(from + (i + 1) * 2),
  }));
}
function part(n: number, segments: TimelineSegment[], fields: Partial<TimelinePart> = {}): TimelinePart {
  return { recording: "a", n, segments, pauseCard: false, ...fields };
}

describe("inside a part", () => {
  it("finds a network drop of two minutes, where the picture is back", () => {
    const gaps = findGaps([part(1, [...segs(0, 60), ...segs(180, 240, "r1_")])]);
    expect(gaps).toEqual([{ recording: "a", before: "p1_r1_seg_00000.ts", seconds: 120, startedAt: new Date(at(60)).toISOString() }]);
  });

  it("finds nothing in a steady feed, or in a hole shorter than five seconds", () => {
    expect(findGaps([part(1, segs(0, 600))])).toEqual([]);
    expect(findGaps([part(1, [...segs(0, 60), ...segs(64, 100, "r1_")])])).toEqual([]);
  });

  it("finds nothing when segments are only late", () => {
    const late = [...segs(0, 60), ...segs(60, 90, "", 30).map((s) => ({ ...s, savedAt: Math.max(s.savedAt, at(80)) })), ...segs(90, 120, "", 45)];
    expect(holesIn(late)).toEqual([]);
  });

  it("finds nothing after a server restart that missed nothing: the rest comes in one go", () => {
    const burst = segs(60, 72, "", 30).map((s, i) => ({ ...s, savedAt: at(72) + i * 50 }));
    expect(findGaps([part(1, [...segs(0, 60), ...burst, ...segs(72, 100, "", 36)])])).toEqual([]);
  });

  it("finds what was lost while the server was down longer than Restreamer remembers", () => {
    // Down from 60 to 120; the last 12 seconds were still there
    const burst = segs(108, 120, "", 54).map((s, i) => ({ ...s, savedAt: at(120) + i * 50 }));
    const [gap, ...more] = findGaps([part(1, [...segs(0, 60), ...burst, ...segs(120, 160, "", 60)])]);
    expect(more).toEqual([]);
    expect(gap.before).toBe("p1_seg_00054.ts");
    expect(gap.seconds).toBeGreaterThanOrEqual(47);
    expect(gap.seconds).toBeLessThanOrEqual(49);
  });

  it("tells two drops apart", () => {
    const gaps = findGaps([part(1, [...segs(0, 60), ...segs(90, 150, "r1_"), ...segs(200, 260, "r2_")])]);
    expect(gaps.map((g) => [g.before, g.seconds])).toEqual([["p1_r1_seg_00000.ts", 30], ["p1_r2_seg_00000.ts", 50]]);
  });
});

describe("around a pause", () => {
  const first = (pausedAt: number | null) => part(1, segs(0, 60), { pausedAt: pausedAt === null ? null : at(pausedAt), pauseCard: true });

  it("does not count a pause, however long", () => {
    expect(findGaps([first(61), part(2, segs(964, 1000), { startedAt: at(960) })])).toEqual([]);
  });

  it("counts picture lost before the pause was pressed, at the pause card", () => {
    const gaps = findGaps([first(100), part(2, segs(964, 1000), { startedAt: at(960) })]);
    expect(gaps).toEqual([{ recording: "a", before: "pause1_seg_00000.ts", seconds: 40, startedAt: new Date(at(60)).toISOString() }]);
  });

  it("counts picture missing after the resume, not the wait before it", () => {
    const gaps = findGaps([first(61), part(2, segs(1000, 1040), { startedAt: at(960) })]);
    expect(gaps).toEqual([{ recording: "a", before: "p2_seg_00000.ts", seconds: 40, startedAt: new Date(at(960)).toISOString() }]);
  });

  it("says nothing about a pause from before its time was noted", () => {
    expect(findGaps([first(null), part(2, segs(964, 1000))])).toEqual([]);
  });
});

describe("between two recordings", () => {
  it("counts from the last picture of one to the first of the next", () => {
    const gaps = findGaps([part(1, segs(0, 60)), part(1, segs(240, 300), { recording: "b", startedAt: at(236) })]);
    expect(gaps).toEqual([{ recording: "b", before: "p1_seg_00000.ts", seconds: 180, startedAt: new Date(at(60)).toISOString() }]);
  });

  it("does not count the time when the camera was away in a pause", () => {
    const gaps = findGaps([
      part(1, segs(0, 60), { pausedAt: at(61) }),
      part(1, segs(964, 1000), { recording: "b", startedAt: at(960) }),
    ]);
    expect(gaps).toEqual([]);
  });

  it("looks past a recording that got no picture", () => {
    const gaps = findGaps([
      part(1, segs(0, 60)),
      part(1, [], { recording: "b", startedAt: at(100) }),
      part(1, segs(180, 240), { recording: "c", startedAt: at(176) }),
    ]);
    expect(gaps.map((g) => [g.recording, g.seconds])).toEqual([["c", 120]]);
  });

  it("starts a film at its first picture, with no gap before it", () => {
    expect(findGaps([part(1, []), part(1, segs(100, 160), { recording: "b" })])).toEqual([]);
  });
});
