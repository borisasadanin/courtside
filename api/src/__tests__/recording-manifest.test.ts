/** Reading a manifest from a phone (#285): nothing in it is trusted. */
import { describe, expect, it } from "vitest";
import { filesOf, highlightFiles, isRecordingId, ManifestError, parseManifest, totalBytes } from "../recording-manifest.js";

const ID = "0f7c8a52-3b1d-4c6e-9a70-5d2e8b4f1c33";
const piece = (n: number) => ({ n, start: (n - 1) * 10, duration: 10, bytes: 1000 + n });
const part = (n: number, pieces = 6) => ({
  n, startedAt: `2026-12-12T12:${String(n * 10).padStart(2, "0")}:00.123Z`, quality: "high", bitrate: 5e6, initBytes: 800,
  pieces: Array.from({ length: pieces }, (_, i) => piece(i + 1)), ended: "pause",
});
const manifest = (more: object = {}) => ({
  version: 1, recordingId: ID, sentAt: "2026-12-12T14:00:00.000Z", final: true, mode: "live", streamIds: ["ab12cd34"], matchId: null,
  cameraName: "Läktaren", team: "Hemmalaget", opponent: "Gästerna", matchDate: "2026-12-12",
  startedAt: "2026-12-12T12:10:00.123Z", endedAt: "2026-12-12T13:40:00.000Z", parts: [part(1), part(2)], events: [], liveQuality: "low", ...more,
});

describe("a manifest", () => {
  it("is read, with texts cut to one line and what is unknown dropped", () => {
    const m = parseManifest(manifest({
      cameraName: "  Läkt\u0000aren\n" + "x".repeat(200), extra: 1,
      events: [{ id: "a", type: "future", at: "2026-12-12T12:11:00Z" }, { id: "b", type: "clip", at: "2026-12-12T12:11:00Z", label: null }],
    }));
    expect(m.cameraName).toMatch(/^Läkt aren x+$/);
    expect(m.cameraName.length).toBeLessThanOrEqual(80);
    expect(m).not.toHaveProperty("extra");
    expect(m.events).toEqual([{ id: "b", type: "clip", at: "2026-12-12T12:11:00.000Z", team: "own" }]);
    expect(m.matchId).toBeUndefined();
  });

  it("names its files itself, from numbers", () => {
    const m = parseManifest(manifest());
    expect([...filesOf(m).keys()].slice(0, 2)).toEqual(["p1/init.mp4", "p1/00001.m4s"]);
    expect(filesOf(m).get("p2/00006.m4s")).toBe(1006);
    expect(totalBytes(m)).toBe(2 * (800 + 6021));
  });

  it.each([
    ["version", { version: 2 }],
    ["a path as id", { recordingId: "../../config" }],
    ["an id in capitals", { recordingId: ID.toUpperCase() }],
    ["a path as stream", { streamIds: ["../x"] }],
    ["too many streams", { streamIds: Array.from({ length: 51 }, (_, i) => `s${i}`) }],
    ["a date that is none", { matchDate: "2026-13-40" }],
    ["a time that is none", { sentAt: "igår" }],
    ["no mode", { mode: "both" }],
    ["final as text", { final: "true" }],
    ["two parts with one number", { parts: [part(1), part(1)] }],
    ["too many pieces", { parts: [part(1, 2501), part(2, 2501)] }],
    ["pieces out of order", { parts: [{ ...part(1), pieces: [piece(2), piece(1)] }] }],
    ["a piece of no bytes", { parts: [{ ...part(1), pieces: [{ ...piece(1), bytes: 0 }] }] }],
    ["a piece too large", { parts: [{ ...part(1), pieces: [{ ...piece(1), bytes: 65 * 1024 * 1024 }] }] }],
    ["half a byte", { parts: [{ ...part(1), pieces: [{ ...piece(1), bytes: 1.5 }] }] }],
    ["endless length", { parts: [{ ...part(1), pieces: [{ ...piece(1), duration: Infinity }] }] }],
    ["too much in all", { parts: [{ ...part(1), pieces: Array.from({ length: 700 }, (_, i) => ({ ...piece(i + 1), bytes: 64 * 1024 * 1024 })) }] }],
    ["an event without id", { events: [{ type: "drop", at: "2026-12-12T12:11:00Z" }] }],
    ["a third team", { events: [{ id: "a", type: "clip", at: "2026-12-12T12:11:00Z", team: "both" }] }],
    ["a result of minus one", { events: [{ id: "a", type: "result", at: "2026-12-12T12:11:00Z", home: -1, away: 0 }] }],
  ])("is refused with %s", (_what, more) => {
    expect(() => parseManifest(manifest(more))).toThrow(ManifestError);
  });

  it("is refused when it is not an object", () => {
    for (const raw of [null, undefined, [], "x", 1]) expect(() => parseManifest(raw)).toThrow(ManifestError);
    expect(isRecordingId("x/y")).toBe(false);
  });

  it("says which pieces the highlights need: 10 s before to 6 s after", () => {
    const m = parseManifest(manifest({
      events: [
        { id: "a", type: "clip", at: "2026-12-12T12:10:33Z", part: 1, offset: 33, team: "own" },
        // Without a place, by its time: 45 s into the second part
        { id: "b", type: "clip", at: "2026-12-12T12:20:45.123Z", team: "opponent" },
      ],
    }));
    expect(new Set(highlightFiles(m))).toEqual(new Set([
      "p1/init.mp4", "p1/00003.m4s", "p1/00004.m4s",
      "p2/init.mp4", "p2/00004.m4s", "p2/00005.m4s", "p2/00006.m4s",
    ]));
  });
});
