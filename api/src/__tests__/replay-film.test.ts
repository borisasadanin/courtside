/**
 * #266, #270: a replay can be a film out of several recordings, whose file
 * names may be the same, with picture missing here and there. The rules live
 * in the website (web/modules/replay-film.js) with no DOM and no requests, so
 * they are run here as they are.
 */
import { describe, it, expect } from "vitest";
import {
  recordingOf, recordingIdsOf, filmsByRecording, filmFragments, clipTime, byClipTime, clipStart,
  gapSpans, aboutHowLong, gapText, passed,
} from "../../../web/modules/replay-film.js";
import { pauseSpans, periodBreakSpans, type Fragment } from "../../../web/modules/replay-sponsor-rules.js";

const T0 = Date.parse("2026-12-14T14:00:00.000Z");
const iso = (seconds: number) => new Date(T0 + seconds * 1000).toISOString();

/** Segments of 2 s as the film's playlist lists them, with the wall clock of each recording. */
function film(parts: { rec: string; at: number; files: string[] }[]): Fragment[] {
  const frags: Fragment[] = [];
  let start = 0;
  for (const { rec, at, files } of parts) {
    files.forEach((file, i) => {
      frags.push({ start, duration: 2, uri: `/api/media/${rec}/${file}`, pdt: T0 + (at + i * 2) * 1000 });
      start += 2;
    });
  }
  return frags;
}
const segs = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, i) => `p1_seg_${String(from + i).padStart(5, "0")}.ts`);

// The app was restarted: two recordings with the same file names, 3 minutes apart.
// Each has one pause, both numbered 1.
const frags = film([
  { rec: "aaa", at: 0, files: [...segs(0, 10), "pause1_seg_000.ts", "pause1_seg_001.ts", ...segs(10, 15)] },
  { rec: "bbb", at: 214, files: [...segs(0, 10), "pause1_seg_000.ts", "pause1_seg_001.ts", ...segs(10, 15)] },
]);

describe("which recording a segment is in (#265)", () => {
  it("is read from its address, with or without host and query", () => {
    expect(recordingOf("/api/media/ab12cd34/p1_seg_00001.ts")).toBe("ab12cd34");
    expect(recordingOf("https://api.example.com/api/media/ab12cd34/p1_seg_00001.ts?t=/x/y")).toBe("ab12cd34");
    expect(recordingOf("p1_seg_00001.ts")).toBeNull();
    expect(recordingOf(undefined)).toBeNull();
  });

  it("is the film's first when the address does not say", () => {
    const { home, frags: named } = filmFragments([{ start: 0, duration: 2, uri: "a.ts" }], "aaa");
    expect(home).toBe("aaa");
    expect(named[0]).toMatchObject({ recording: "aaa", file: "a.ts" });
  });
});

describe("a film's recordings (#264)", () => {
  it("are its recordingIds, or itself from an API without them", () => {
    expect(recordingIdsOf({ id: "aaa", recordingIds: ["aaa", "bbb"] })).toEqual(["aaa", "bbb"]);
    expect(recordingIdsOf({ id: "aaa" })).toEqual(["aaa"]);
    expect(recordingIdsOf({ id: "aaa", recordingIds: [] })).toEqual(["aaa"]);
    expect(recordingIdsOf(null)).toEqual([]);
  });

  it("lead a clip from any of them to the film", () => {
    const one = { id: "aaa", recordingIds: ["aaa", "bbb"] };
    const old = { id: "ccc" };
    const films = filmsByRecording([one, old]);
    expect(films.get("bbb")).toBe(one);
    expect(films.get("aaa")).toBe(one);
    expect(films.get("ccc")).toBe(old);
    expect(films.get("ddd")).toBeUndefined();
  });
});

describe("pauses in a film (#266)", () => {
  it("with the same number in two recordings are two pauses, each with its own type", () => {
    const pauses = [{ n: 1, type: "timeout" }, { n: 1, type: "period", recording: "bbb" }];
    expect(pauseSpans(frags, pauses, "aaa").map((s) => [s.recording, s.start, s.end, s.type])).toEqual([
      ["aaa", 20, 24, "timeout"],
      ["bbb", 54, 58, "period"],
    ]);
    expect(periodBreakSpans(frags, pauses, "aaa").map((b) => [b.start, b.surface])).toEqual([[54, "p1"]]);
  });

  it("are two breaks with a key each, so both get their sponsor clips", () => {
    const breaks = periodBreakSpans(frags, [], "aaa");
    expect(breaks.map((b) => b.surface)).toEqual(["p1", "p2"]);
    expect(new Set(breaks.map((b) => b.key)).size).toBe(2);
    // The first recording's key is the same as before there were films
    expect(breaks[0].key).toBe("break:1");
  });

  it("belong to the first recording also when the playlist has nothing of it", () => {
    const onlySecond = frags.filter((f) => f.uri!.includes("/bbb/"));
    const pauses = [{ n: 1, type: "timeout" }, { n: 1, type: "period", recording: "bbb" }];
    expect(pauseSpans(onlySecond, pauses, "aaa").map((s) => s.type)).toEqual(["period"]);
  });
});

describe("where a highlight starts (#266)", () => {
  const whole = filmFragments(frags, "aaa");

  it("is its first segment in its own recording, not one with the same name in another", () => {
    const clip = { startSegment: "p1_seg_00003.ts", createdAt: iso(0) };
    expect(clipStart({ ...clip, streamId: "aaa" }, whole)).toBe(6);
    expect(clipStart({ ...clip, streamId: "bbb" }, whole)).toBe(40);
  });

  it("is told by the press when the segment is not there, however late the press arrived", () => {
    // Pressed 12 s in, saved an hour later
    const late = { streamId: "aaa", startSegment: "gone.ts", pressedAt: iso(12), createdAt: iso(3600) };
    expect(clipStart(late, whole)).toBe(6);
  });

  it("is told by the save time on clips from before", () => {
    expect(clipStart({ streamId: "aaa", createdAt: iso(18) }, whole)).toBe(10);
    expect(clipStart({ streamId: "aaa", createdAt: iso(7200) }, whole)).toBeNull();
  });

  it("is unknown without both segment and clock", () => {
    const noClock = filmFragments(frags.map((f) => ({ ...f, pdt: null })), "aaa");
    expect(clipStart({ streamId: "aaa", createdAt: iso(18) }, noClock)).toBeNull();
  });

  it("orders the highlights by when they happened", () => {
    const early = { streamId: "a", pressedAt: iso(10), createdAt: iso(900) };
    const later = { streamId: "a", createdAt: iso(100) };
    expect([later, early].sort(byClipTime)).toEqual([early, later]);
    expect(clipTime(early)).toBe(iso(10));
    expect(clipTime({ ...early, pressedAt: "nonsens" })).toBe(iso(900));
  });
});

describe("gaps on the time line (#270)", () => {
  it("are where the picture comes back, in the recording they name", () => {
    const gaps = [
      { before: "p1_seg_00000.ts", recording: "bbb", seconds: 180 },
      { before: "p1_seg_00005.ts", seconds: 20 },
    ];
    expect(gapSpans(frags, gaps, "aaa")).toEqual([
      { start: 10, seconds: 20 },
      { start: 34, seconds: 180 },
    ]);
  });

  it("are none from an API without them, and never a gap whose segment is not there", () => {
    expect(gapSpans(frags, undefined, "aaa")).toEqual([]);
    expect(gapSpans(frags, [{ before: "gone.ts", seconds: 20 }, { before: "p1_seg_00001.ts", seconds: 0 }], "aaa")).toEqual([]);
  });

  it("say about how long", () => {
    expect(gapText(180)).toBe("Avbrott, cirka 3 minuter saknas");
    expect(gapText(21)).toBe("Avbrott, cirka 20 sekunder saknas");
    expect(aboutHowLong(5)).toBe("cirka 5 sekunder");
    expect(aboutHowLong(58)).toBe("cirka 1 minut");
    expect(aboutHowLong(89)).toBe("cirka 1 minut");
    expect(aboutHowLong(3570)).toBe("cirka 1 timme");
    expect(aboutHowLong(4200)).toBe("cirka 1 timme och 10 minuter");
    expect(aboutHowLong(7300)).toBe("cirka 2 timmar");
  });
});

describe("passing a gap (#270)", () => {
  const gaps = [{ start: 10, seconds: 20 }, { start: 34, seconds: 180 }];

  it("is ordinary playback across it", () => {
    expect(passed(gaps, 9.9, 10.15)).toBe(gaps[0]);
    expect(passed(gaps, 33.9, 34)).toBe(gaps[1]);
    expect(passed(gaps, 10.15, 10.4)).toBeNull();
  });

  it("is not a seek, a jump, going back, or the first moment after a load", () => {
    expect(passed(gaps, 9.9, 10.15, { seeking: true })).toBeNull();
    expect(passed(gaps, 5, 12)).toBeNull();
    expect(passed(gaps, 12, 9)).toBeNull();
    expect(passed(gaps, null, 10.1)).toBeNull();
  });

  it("works on before the film's gaps are known", () => {
    expect(passed(undefined as never, 1, 2)).toBeNull();
  });
});
