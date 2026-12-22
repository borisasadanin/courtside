/**
 * What the player shows of the hall's scoreboard at a moment in the video. The
 * rules live in the website (web/modules/scoreboard-rules.js) with no DOM and
 * no requests, so they are run here as they are.
 */
import { describe, expect, it } from "vitest";
import { clockText, pauseTimeAt, scoreboardAt, segmentKey, spokenScoreboard, type SegmentRecord } from "../../../web/modules/scoreboard-rules.js";

/** Segments of 2 s, one after the other. */
const frags = (...files: string[]) => files.map((file, i) => ({ start: i * 2, duration: 2, uri: `/api/media/${file}?sig=x` }));
const records = (all: Record<string, unknown[][]>) =>
  new Map<string, SegmentRecord>(Object.entries(all).map(([key, changes]) => [key, { file: key.split("/")[1], last: 1.8, changes }]));

const START = [[-10, "synced", true], [-10, "own", 10], [-10, "opponent", 8], [-10, "period", 2], [-10, "clock", [6_200, -1, 100, 0]]];
const FILM = frags("s1/p1_a0.ts", "s1/p1_a1.ts", "s1/p1_a2.ts", "s1/p1_a3.ts", "s1/p1_a4.ts", "s1/p1_a5.ts");
const at = (all: Record<string, unknown[][]>, time: number, film = FILM) => scoreboardAt(film, records(all), time);
const clock = (shown: ReturnType<typeof scoreboardAt>) => (shown?.clock ? clockText(shown.clock) : null);

describe("scoreboardAt", () => {
  it("counts the clock down a whole second at a time", () => {
    const all = { "s1/p1_a0.ts": START };
    expect(at(all, 0)).toMatchObject({ own: 10, opponent: 8, period: 2 });
    expect([0, 0.99, 1, 2.5].map((t) => clock(at(all, t)))).toEqual(["1:02", "1:02", "1:01", "1:00"]);
  });

  it("shows a change from its own picture, also when a later segment tells of it", () => {
    const all = { "s1/p1_a0.ts": START, "s1/p1_a1.ts": START, "s1/p1_a2.ts": [...START.slice(0, 1), [-0.5, "own", 12]] };
    expect(at(all, 3.4)!.own).toBe(10);
    expect(at(all, 3.6)!.own).toBe(12);
  });

  it("goes over to tenths in the last minute, and stands still when the clock does", () => {
    const all = { "s1/p1_a0.ts": [...START, [1, "clock", [5_999, -1, 10, 1]], [1.5, "clock", [5_951, 0, 1, 1.5]]] };
    expect([0.9, 1, 1.25, 1.6, 4].map((t) => clock(at(all, t)))).toEqual(["1:02", "59.9", "59.7", "59.5", "59.5"]);
  });

  it("never counts past zero, and counts up when the board does", () => {
    expect(clock(at({ "s1/p1_a0.ts": [[-10, "synced", true], [0, "clock", [50, -1, 10, 0]]] }, 1.5))).toBe("0.0");
    expect(clock(at({ "s1/p1_a0.ts": [[-10, "synced", true], [0, "clock", [5_900, 1, 100, 0]]] }, 1.5))).toBe("1:00");
  });

  it("shows no clock when the cameras are out of step, but still the score", () => {
    const shown = at({ "s1/p1_a0.ts": [...START, [1, "synced", false]] }, 1.2)!;
    expect(shown).toMatchObject({ own: 10, clock: null });
  });

  it("shows nothing rather than something old", () => {
    const all = { "s1/p1_a0.ts": START };
    expect(at(all, 6.7)).not.toBeNull();
    expect(at(all, 6.9)).toBeNull();
    expect(at({}, 1)).toBeNull();
    expect(scoreboardAt([], records(all), 1)).toBeNull();
    expect(at(all, 60)).toBeNull();
    expect(at({ "s1/p1_a0.ts": [[-10, "synced", true], [0, "own", null], [0, "clock", null]] }, 1)).toBeNull();
  });

  it("does not run on across a pause, a restart or into another recording", () => {
    for (const next of ["s1/pause1_seg_00000.ts", "s1/p1_r1_a0.ts", "s1/p2_a0.ts", "s2/p1_a0.ts"]) {
      const film = frags("s1/p1_a0.ts", next);
      expect(at({ "s1/p1_a0.ts": START }, 2.1, film), next).toBeNull();
      // Nor does what comes after reach back
      expect(at({ "s1/p1_a0.ts": START, [next]: [[-5, "own", 99]] }, 1.9, film)!.own, next).toBe(10);
    }
  });

  it("starts anywhere in the film", () => {
    const all = Object.fromEntries(FILM.map((f) => [segmentKey(f.uri), START]));
    expect(clock(at(all, 10.1))).toBe("1:02");
  });
});

describe("what is said", () => {
  it("names the teams, and what is not known", () => {
    const teams = { own: "Älta", opponent: "Hornets" };
    expect(spokenScoreboard({ own: 46, opponent: 41, period: 4, clock: null }, teams)).toBe("Ställning: Älta 46, Hornets 41, period 4");
    expect(spokenScoreboard({ own: null, opponent: 41, period: null, clock: null }, teams)).toBe("Ställning: Älta okänt, Hornets 41");
  });
});

describe("manual camera cards", () => {
  it("expires, closes by identity and never revives interrupted cards on seeking", async () => {
    const { manualCardAt } = await import("../../../web/modules/scoreboard-rules.js");
    const show = { version: 1 as const, id: "a", matchId: "m", cameraId: "c", type: "show-panel" as const, matchTimeMs: 12000 };
    const next = { ...show, id: "b", type: "show-scoreboard" as const, matchTimeMs: 18000 };
    const close = { ...show, id: "stop", type: "close" as const, targetId: "a", matchTimeMs: 19000 };
    const events = [next, show, close, show];
    expect(manualCardAt(events, "m", 12000)).toEqual(show);
    expect(manualCardAt(events, "m", 16990)).toEqual(show);
    expect(manualCardAt(events, "m", 17000)).toBeNull();
    expect(manualCardAt(events, "m", 19000)).toEqual(next);
    expect(manualCardAt(events, "m", 20000, [19500])).toBeNull();
    expect(manualCardAt(events, "m", 18500, [19500])).toEqual(next);
    expect(manualCardAt([{ ...close, matchTimeMs: 14000 }, show], "m", 14000)).toBeNull();
    expect(manualCardAt(events, "other", 12000)).toBeNull();
  });
});

describe("cameraScoreboardAt", () => {
  it("qualifies snapshots and requires stable recovery after a gap", async () => {
    const { cameraScoreboardAt } = await import("../../../web/modules/scoreboard-rules.js");
    const reading = (timeMs: number, extra = {}) => ({ matchId: "a", timeMs, own: 0, opponent: 0, synced: true, clock: { hundredths: 6000, seconds: false }, ...extra });
    expect(cameraScoreboardAt([reading(0, { opponent: null })], "a", 0).shown).toBeNull();
    expect(cameraScoreboardAt([reading(0, { synced: false })], "a", 0).shown).toBeNull();
    const history = [reading(0), reading(500, { own: null }), reading(2100, { synced: false }), reading(2200), reading(2700, { clock: null }), reading(3000), reading(4000)];
    expect(cameraScoreboardAt(history, "a", 2000).shown?.clock?.hundredths).toBe(6000);
    expect(cameraScoreboardAt(history, "a", 2100).shown).toBeNull();
    expect(cameraScoreboardAt(history, "a", 3999).shown).toBeNull();
    expect(cameraScoreboardAt(history, "a", 4000).shown).toMatchObject({ own: 0, opponent: 0 });
    expect(cameraScoreboardAt(history, "b", 4000)).toEqual({ shown: null, safeScore: null });
    const incomplete = [reading(0), reading(100, { own: null })];
    expect(cameraScoreboardAt(incomplete, "a", 1500).safeScore).toEqual({ own: 0, opponent: 0 });
    expect(cameraScoreboardAt(incomplete, "a", 3000).safeScore).toBeNull();
  });
});


describe("unanchored synthetic pause", () => {
  it("requires an adjacent anchor and an unambiguous same-match pause", () => {
    const film = frags("s1/p1_a0.ts", "s1/pause1_a0.ts", "s1/pause1_a1.ts");
    const data = new Map<string, SegmentRecord>([["s1/p1_a0.ts", { file: "p1_a0.ts", last: 1.9, changes: [], matchAnchors: [[1.9, 10000]] }]]);
    const pause = { matchId: "m", type: "pause", timeMs: 10100 };
    expect(pauseTimeAt(film, data, 5, [pause], "m")).toBe(10100);
    expect(pauseTimeAt(film, data, 5, [pause], "other")).toBeNull();
    expect(pauseTimeAt(film, new Map(), 5, [pause], "m")).toBeNull();
    expect(pauseTimeAt(film, data, 5, [pause, { matchId: "m", type: "resume", timeMs: 30000 }], "m")).toBe(10100);
    expect(pauseTimeAt(film, data, 5, [{ ...pause, type: "timeout" }], "m")).toBe(10100);
  });
});
