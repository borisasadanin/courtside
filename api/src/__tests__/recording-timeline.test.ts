/** Putting the phone's picture and the broadcast's together (#290–#292). Pure rules, on made-up times. */
import { describe, expect, it } from "vitest";
import {
  assembleFilm, clipWindow, gapsOf, layoutOf, placeBroadcast, playlistOf, problemWith, readPlaylist, secondsOf,
  uncoveredSeconds, type PhonePause, type PhoneSegment, type StoredRecording,
} from "../recording-timeline.js";
import { feedOf, markFeedRestarts } from "../playlist-rewrite.js";

const T0 = Date.parse("2026-12-12T12:00:00Z");
const at = (s: number) => T0 + s * 1000;
const s = (ms: number) => (ms - T0) / 1000;

/** A recording: runs of two-second segments filmed from..to, saved `delay` later; "pause" between parts. */
function recording(id: string, content: ([number, number] | "pause")[], { delay = 2, late = () => 0 }: { delay?: number; late?: (filmed: number) => number } = {}): StoredRecording {
  const lines: string[] = ["#EXTM3U"];
  const savedAt = new Map<string, number>();
  const pauses: StoredRecording["pauses"] = [];
  let part = 1;
  let run = 0;
  for (const c of content) {
    if (c === "pause") {
      lines.push("#EXT-X-DISCONTINUITY", "#EXTINF:4,", `pause${part}_seg_00000.ts`, "#EXT-X-DISCONTINUITY");
      pauses.push({ n: part, type: "period" });
      part++;
      run = 0;
      continue;
    }
    for (let t = c[0], i = 0; t < c[1]; t += 2, i++) {
      const file = `p${part}_${run ? `r${run}_` : ""}seg_${String(i).padStart(5, "0")}.ts`;
      lines.push("#EXTINF:2.0,", file);
      savedAt.set(file, at(t + 2 + delay + late(t)));
    }
    run++;
  }
  const first = content.find((c) => c !== "pause") as [number, number];
  return { id, createdAt: at(first[0] - 2), playlist: readPlaylist(lines.join("\n")), savedAt, filmedAt: new Map(), pauses };
}

const phone = (parts: [number, number][], rec: (t: number) => string = () => "a"): PhoneSegment[] =>
  parts.flatMap(([from, to], p) => Array.from({ length: (to - from) / 2 }, (_, i) => ({
    file: `p${1001 + p}_0f7c8a52_${String(i).padStart(7, "0")}.ts`, recording: rec(from + i * 2), part: p + 1, start: at(from + i * 2), duration: 2,
  })));

function make(recordings: StoredRecording[], parts: [number, number][], live: [string, number][] = [], pauses: PhonePause[] = []) {
  const placed = placeBroadcast(recordings, live.map(([streamId, t]) => ({ streamId, at: at(t) })));
  const layout = layoutOf(recordings, placed);
  const of = (t: number) => [...layout].reverse().find((l) => at(t + 1) >= l.from)!.recording;
  return { film: assembleFilm(recordings, placed, layout, phone(parts, of), pauses), placed, layout };
}
/** The film in words: "phone 0-60", "pause", … */
function told({ items }: ReturnType<typeof make>["film"]): string[] {
  const out: { from: string; start: number; end: number }[] = [];
  for (const i of items) {
    const last = out.at(-1);
    const end = i.start + i.duration * 1000;
    if (last && last.from === i.from && i.from !== "pause" && Math.abs(i.start - last.end) < 500) last.end = end;
    else out.push({ from: i.from, start: i.start, end });
  }
  return out.map((o) => (o.from === "pause" ? "pause" : `${o.from} ${Math.round(s(o.start))}-${Math.round(s(o.end))}`));
}

describe("when a broadcast segment was filmed", () => {
  it("is told by the phone's live event, however late single ones were saved", () => {
    const r = recording("a", [[4, 60]], { delay: 2.5, late: (t) => (t === 20 ? 6 : t === 22 ? 4 : t === 24 ? 2 : 0) });
    const placed = placeBroadcast([r], [{ streamId: "a", at: at(4) }]).get("a")!;
    placed.forEach((p, i) => expect(Math.abs(s(p.start) - (4 + i * 2))).toBeLessThan(0.3));
    expect(placed.every((p, i) => i === 0 || p.joins)).toBe(true);
  });

  it("jumps over picture lost within a run", () => {
    const r = recording("a", [[4, 60]], { late: (t) => (t >= 30 ? 12 : 0) });
    const placed = placeBroadcast([r], [{ streamId: "a", at: at(4) }]).get("a")!;
    expect(placed.filter((p) => !p.joins)).toHaveLength(2);
    expect(s(placed.at(-1)!.start)).toBeCloseTo(58 + 12, 0);
  });

  it("is in order also when nothing says when anything was saved", () => {
    const r = { ...recording("a", [[4, 60]]), savedAt: new Map() };
    const placed = placeBroadcast([r], []).get("a")!;
    expect(placed.every((p, i) => i === 0 || p.start > placed[i - 1].start)).toBe(true);
  });
});

describe("the film", () => {
  it("is the phone's where it has any, the broadcast's in its holes", () => {
    const { film } = make([recording("a", [[4, 100]])], [[0, 30], [50, 100]], [["a", 4]]);
    expect(told(film)).toEqual(["phone 0-30", "broadcast 30-50", "phone 50-100"]);
    expect(gapsOf(film).size).toBe(0);
  });

  it("has a gap only where neither has picture", () => {
    const { film } = make([recording("a", [[4, 40], [60, 100]])], [[0, 30], [70, 100]], [["a", 4], ["a", 60]]);
    expect(told(film)).toEqual(["phone 0-30", "broadcast 30-40", "broadcast 60-70", "phone 70-100"]);
    const [gap, ...more] = gapsOf(film).get("a")!;
    expect(more).toEqual([]);
    expect(gap).toMatchObject({ before: "p1_r1_seg_00000.ts", seconds: 20 });
  });

  it("keeps the platform's pause and its number, also when the broadcast was off around it", () => {
    const { film } = make([recording("a", [[4, 40], "pause", [112, 160]])], [[0, 60], [100, 160]], [["a", 4], ["a", 112]],
      [{ type: "period", at: at(60), resumedAt: at(100) }]);
    expect(told(film)).toEqual(["phone 0-60", "pause", "phone 100-160"]);
    expect(film.pauses).toHaveLength(1);
    expect(film.pauses[0]).toMatchObject({ n: 1, recording: "a", isNew: false });
    expect(gapsOf(film).size).toBe(0);
  });

  it("gets a pause the platform never heard of, with a number of its own", () => {
    const { film } = make([recording("a", [[4, 40], "pause", [104, 160]])], [[0, 40], [100, 160], [200, 260]], [["a", 4]],
      [{ type: "period", at: at(40), resumedAt: at(100) }, { type: "timeout", at: at(160), resumedAt: at(200) }]);
    expect(film.items.filter((i) => i.from === "pause").map((i) => i.file)).toEqual(["pause1_seg_00000.ts", "pause3_seg_00000.ts"]);
    expect(film.pauses[1]).toMatchObject({ n: 3, type: "timeout", isNew: true });
  });

  it("is divided between the recordings, each with names of its own folder, and nothing twice", () => {
    const { film, layout } = make([recording("a", [[4, 60]]), recording("b", [[80, 120]])], [[0, 130]], [["a", 4], ["b", 80]]);
    expect(layout.map((l) => l.recording)).toEqual(["a", "b"]);
    expect(told(film)).toEqual(["phone 0-130"]);
    const order = film.items.map((i) => i.recording).join("");
    expect(order).toMatch(/^a+b+$/);
    expect(new Set(film.items.map((i) => i.file)).size).toBe(film.items.length);
  });

  it("gives a pause that one recording ended with, and the next came back from, an end", () => {
    const a = recording("a", [[4, 60]]);
    a.pauses = [{ n: 1, type: "period", at: new Date(at(60)).toISOString() }];
    const { film } = make([a, recording("b", [[100, 140]])], [[0, 60], [98, 140]], [["a", 4], ["b", 100]], [{ type: "period", at: at(60) }]);
    expect(told(film)).toEqual(["phone 0-60", "pause", "phone 98-140"]);
    // Without one, films.ts would put a second pause card there.
    expect(s(Date.parse(film.pauses[0].resumedAt!))).toBe(98);
  });

  it("does not begin or end with a pause", () => {
    const { film } = make([recording("a", [[4, 60], "pause"])], [[0, 60]], [["a", 4]], [{ type: "period", at: at(60) }]);
    expect(told(film)).toEqual(["phone 0-60"]);
  });
});

describe("a pause with the network gone around it", () => {
  /** Pauses pressed at these moments, which the platform was told, whatever picture it had. */
  function match(broadcast: [number, number][], presses: [number, number][], phoneSkew = 0) {
    const r = recording("a", broadcast.flatMap((b, i) => (i === 0 ? [b] : ["pause" as const, b])));
    r.pauses = presses.map(([from, to], i) => ({
      n: i + 1, type: "period", at: new Date(at(from + phoneSkew)).toISOString(), resumedAt: new Date(at(to + phoneSkew)).toISOString(),
    }));
    const pauses = presses.map(([from, to]): PhonePause => ({ type: "period", at: at(from), said: at(from + phoneSkew), resumedAt: at(to) }));
    return { r, pauses };
  }
  const markers = ({ items }: ReturnType<typeof make>["film"]) => items.filter((i) => i.from === "pause").map((i) => [i.file, s(i.start)]);

  describe.each([["10 s", 10], ["60 s", 60], ["5 min", 300]])("for %s", (_long, gone) => {
    it.each([
      ["before it", [[0, 600 - gone], [900, 1200]]],
      ["after it", [[0, 600], [900 + gone, 1500]]],
      ["on both sides", [[0, 600 - gone], [900 + gone, 1500]]],
    ] as [string, [number, number][]][])("%s, has it once, where it was pressed", (_where, parts) => {
      const { r, pauses } = match(parts, [[600, 900]]);
      const { film } = make([r], [[0, 600], [900, 1500]], [["a", 0]], pauses);
      expect(told(film)).toEqual(["phone 0-600", "pause", "phone 900-1500"]);
      expect(markers(film)).toEqual([["pause1_seg_00000.ts", 600]]);
      expect(film.pauses).toMatchObject([{ n: 1, isNew: false, at: new Date(at(600)).toISOString(), resumedAt: new Date(at(900)).toISOString() }]);
      expect(gapsOf(film).size).toBe(0);
      // A star pressed while the network was gone is of the phone's picture
      expect(clipWindow(film.items, at(595))!.every((i) => i.from === "phone")).toBe(true);
    });
  });

  it("has every one of several pauses once, with their own numbers", () => {
    const { r, pauses } = match([[0, 240], [700, 900], [1300, 1400]], [[300, 400], [960, 1080]]);
    const { film } = make([r], [[0, 300], [400, 960], [1080, 1400]], [["a", 0]], pauses);
    expect(told(film)).toEqual(["phone 0-300", "pause", "phone 400-960", "pause", "phone 1080-1400"]);
    expect(markers(film)).toEqual([["pause1_seg_00000.ts", 300], ["pause2_seg_00000.ts", 960]]);
  });

  it("has both pauses when the network was gone from before the first until after the second", () => {
    const { r, pauses } = match([[0, 240], [500, 500], [1300, 1400]], [[300, 400], [960, 1080]]);
    const { film } = make([r], [[0, 300], [400, 960], [1080, 1400]], [["a", 0]], pauses);
    expect(told(film)).toEqual(["phone 0-300", "pause", "phone 400-960", "pause", "phone 1080-1400"]);
    expect(markers(film)).toEqual([["pause1_seg_00000.ts", 300], ["pause2_seg_00000.ts", 960]]);
  });

  it("is still the same one when the phone's clock is two minutes off", () => {
    const { r, pauses } = match([[0, 540], [900, 1200]], [[600, 900]], -120);
    expect(told(make([r], [[0, 600], [900, 1200]], [["a", 0]], pauses).film)).toEqual(["phone 0-600", "pause", "phone 900-1200"]);
  });

  it("goes by the picture in a recording from before the moment was noted", () => {
    const r = recording("a", [[0, 600], "pause", [900, 1200]]);
    const { film } = make([r], [[0, 600], [900, 1200]], [["a", 0]], [{ type: "period", at: at(600), resumedAt: at(900) }]);
    expect(markers(film)).toHaveLength(1);
  });

  it("is told as missing picture where the phone has none either", () => {
    const { r, pauses } = match([[0, 540], [904, 1200]], [[600, 900]]);
    const { film } = make([r], [[0, 100]], [["a", 0]], pauses);
    expect(told(film)).toEqual(["phone 0-100", "broadcast 100-540", "pause", "broadcast 904-1200"]);
    // Before the pause was pressed, but not the moment the camera needed to come back
    expect(gapsOf(film).get("a")).toMatchObject([{ before: "pause1_seg_00000.ts", seconds: 60 }]);
  });
});

describe("a film that grew after some of the work was done", () => {
  const a = recording("a", [[0, 100]]);
  const b = recording("b", [[200, 300], "pause", [400, 500], "pause", [600, 700]]);
  it("keeps the place of what was there and gives the new recording its own", () => {
    const before = layoutOf([a], placeBroadcast([a], []));
    const placed = placeBroadcast([a, b], [{ streamId: "a", at: at(0) }, { streamId: "b", at: at(200) }]);
    const layout = layoutOf([a, b], placed, before);
    expect(layout).toEqual([{ recording: "a", from: 0 }, { recording: "b", from: at(200) }]);
    const film = assembleFilm([a, b], placed, layout, phone([[0, 100]]), []);
    expect(told(film)).toEqual(["phone 0-100", "broadcast 200-300", "pause", "broadcast 400-500", "pause", "broadcast 600-700"]);
    // Asked again when the picture has been exchanged: nothing moves
    expect(layoutOf([a, b], new Map([["b", [{ ...placed.get("b")![0], start: at(201) }]]]), layout)).toEqual(layout);
  });
});

describe("what nobody has picture of", () => {
  it("is counted when a whole piece lacks it, not when its edges do", () => {
    const { film } = make([recording("a", [[0, 100]])], [[0, 50], [60, 100], [110, 150], [160, 200]], [["a", 0]]);
    const piece = (from: number) => ({ start: at(from), duration: 10 });
    expect(uncoveredSeconds(film, [piece(50)])).toBe(0);
    expect(uncoveredSeconds(film, [piece(50), piece(150)])).toBe(10);
    expect(uncoveredSeconds(film, [{ start: at(151), duration: 0.4 }])).toBeCloseTo(0.4);
  });
});

describe("the new playlist", () => {
  it("has a discontinuity at every change and nowhere else, and needs no more when served", () => {
    const { film } = make([recording("a", [[4, 100]])], [[0, 30], [50, 100]], [["a", 4]]);
    const text = playlistOf(film.items);
    expect(text.match(/#EXT-X-DISCONTINUITY/g)).toHaveLength(2);
    expect(markFeedRestarts(text)).toBe(text);
    for (const e of readPlaylist(text)) expect(feedOf(e.file)).not.toBeNull();
  });
});

describe("a highlight", () => {
  const { film } = make([recording("a", [[4, 60], "pause", [104, 200]])], [[0, 60], [100, 140], [160, 200]], [["a", 4]],
    [{ type: "period", at: at(60), resumedAt: at(100) }]);
  const span = (t: number) => {
    const w = clipWindow(film.items, at(t));
    return w && [s(w[0].start), s(w.at(-1)!.start) + w.at(-1)!.duration, new Set(w.map((i) => i.from)).size];
  };
  it("is about eight seconds and ends at least two after the press", () => {
    expect(span(31)).toEqual([26, 34, 1]);
  });
  it("never reaches over a pause", () => {
    expect(span(59)).toEqual([52, 60, 1]);
    expect(span(101)).toEqual([100, 108, 1]);
  });
  it("pressed in the pause is of what came before it, and later of nothing", () => {
    expect(span(70)).toEqual([52, 60, 1]);
    expect(span(95)).toBeNull();
  });
  it("goes on where the picture changes from the phone to the broadcast", () => {
    const [from, to, sources] = span(141)!;
    expect(to - from).toBeGreaterThanOrEqual(7.5);
    expect(from).toBeLessThan(137);
    expect(sources).toBe(2);
  });
});

describe("the check before the swap", () => {
  const { film } = make([recording("a", [[4, 600]])], [[0, 600]], [["a", 4]]);
  const good = { oldSeconds: 596, oldHasSound: true, promised: 600, usable: 600, withSound: 600 };
  it("passes a whole film", () => {
    expect(secondsOf(film.items)).toBeCloseTo(600);
    expect(problemWith(film, good)).toBeNull();
  });
  it.each([
    ["shorter than the old one", { oldSeconds: 700 }, /kortare/],
    ["much could not be used", { usable: 500 }, /gick att använda/],
    ["sound is missing", { withSound: 400 }, /Ljudet/],
    ["all sound is missing and the broadcast had it", { withSound: 0 }, /Ljudet/],
  ])("stops one where %s", (_what, more, text) => {
    expect(problemWith(film, { ...good, ...more })).toMatch(text);
  });
  it("passes a silent one when the broadcast was silent too", () => {
    expect(problemWith(film, { ...good, withSound: 0, oldHasSound: false })).toBeNull();
  });
});
