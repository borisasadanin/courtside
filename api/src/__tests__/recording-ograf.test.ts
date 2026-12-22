import { describe, expect, it } from "vitest";
import { graphicAnchors } from "../recording-ograf.js";
import { parseManifest } from "../recording-manifest.js";

describe("recording graphic positions", () => {
  it("maps explicit positions to renamed segments across parts without filling holes", () => {
    const event = (id: string, part: number, offset: number) => ({ id, at: "2026-01-01T00:00:00Z", type: "graphic", part, offset, graphic: { matchId: "match", matchTimeMs: offset * 1000 } });
    const manifest = parseManifest({ version: 1, recordingId: "12345678-1234-1234-1234-123456789abc", sentAt: "2026-01-01T00:00:00Z", startedAt: "2026-01-01T00:00:00Z", final: true, mode: "local", streamIds: [], matchId: "match", matchDate: "2026-01-01", parts: [], events: [event("a", 1, 2), event("gap", 1, 6), event("b", 2, 1)] });
    const result = graphicAnchors(manifest, [{ recording: "r1", file: "new.ts", part: 1, offset: 0, duration: 4 }, { recording: "r2", file: "other.ts", part: 2, offset: 0, duration: 3 }]);
    expect([...result]).toEqual([["r1/new.ts", [[2, 2000]]], ["r2/other.ts", [[1, 1000]]]]);
    expect(graphicAnchors({ ...manifest, matchId: undefined }, []) .size).toBe(0);
  });
});
