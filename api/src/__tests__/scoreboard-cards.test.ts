import { describe, expect, it } from "vitest";
import { resultCards, type SegmentRecord } from "../../../web/modules/scoreboard-rules.js";

const score = { period: 1, clock: null, own: 6, opponent: 0 };
const film = () => Array.from({ length: 15 }, (_, i) => ({
  start: 2 * i, duration: 2, uri: `/api/media/match/p1_a${i}.ts?signature=x`,
}));

describe("large result cards on the video timeline", () => {
  it("shows each period once, including a change reported by a later segment", () => {
    const frags = film();
    const records = new Map<string, SegmentRecord>();
    for (let i = 0; i < frags.length; i++) {
      const file = `p1_a${i}.ts`;
      const period = i === 4 ? null : i < 7 ? 1 : 2;
      records.set("match/" + file, { file, last: 1.9, changes: [[i === 7 ? -1.5 : -10, "period", period]] });
    }
    const at = resultCards(frags, records, new Set(), true);
    expect(at(0, score)).toBe(true);
    expect(at(10, score)).toBe(false);
    expect(at(12.49, score)).toBe(false);
    const second = { ...score, period: 2 };
    expect(at(12.5, second)).toBe(true);
    expect(at(22.5, second)).toBe(false);
    expect(at(14, second)).toBe(true);
    expect(resultCards(frags, records, new Set(), false)(14, second)).toBe(false);
  });

  it("follows manual cues, HLS timestamp adjustments and seeks without crossing breaks", () => {
    const frags = film();
    frags[5].uri = "/api/media/match/p2_a0.ts";
    const at = resultCards(frags, new Map(), new Set(["match/p1_a2.ts"]), false);
    expect(at(3.9, score)).toBe(false);
    expect(at(4, score)).toBe(true);
    expect(at(10.1, score)).toBe(false);
    expect(at(4, null)).toBe(false);
    expect(at(4, { ...score, opponent: null })).toBe(false);
    frags[2].start = 4.25;
    expect(at(4, score)).toBe(false);
    expect(at(4.25, score)).toBe(true);
  });
});
