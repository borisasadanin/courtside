/**
 * #301: what the viewers are told about a match that is not sent live. The
 * rules live in the website (web/modules/not-live.js).
 */
import { describe, it, expect } from "vitest";
import { comesLater, awaitingReplay, restComesLater, NOT_LIVE_TEXT, REST_LATER_TEXT } from "../../../web/modules/not-live.js";

const match = { date: "2026-12-14", time: "14:00", status: "planned", notLive: true, recordingIds: [] as string[] };
const at = (s: string) => new Date(s);

describe("a match that is not sent live", () => {
  it("has the promised text", () => {
    expect(NOT_LIVE_TEXT).toBe("Matchen sänds inte live. Den läggs upp efter matchen.");
  });

  it("is told about until it is live or has a replay", () => {
    expect(comesLater(match)).toBe(true);
    expect(comesLater({ ...match, status: "live" })).toBe(false);
    expect(comesLater({ ...match, status: "ended", recordingIds: ["aaa"] })).toBe(false);
    expect(comesLater({ ...match, recordingIds: ["aaa"] })).toBe(false);
  });

  it("is never any other match, nor one from an API that does not know of it", () => {
    expect(comesLater({ date: "2026-12-14", status: "planned" })).toBe(false);
    expect(comesLater({ ...match, notLive: false })).toBe(false);
    expect(comesLater(null)).toBe(false);
  });

  it("waits among the replays from when it starts, for two weeks", () => {
    expect(awaitingReplay(match, at("2026-12-14T13:59:00"))).toBe(false);
    expect(awaitingReplay(match, at("2026-12-14T14:00:00"))).toBe(true);
    expect(awaitingReplay(match, at("2026-12-20T09:00:00"))).toBe(true);
    expect(awaitingReplay(match, at("2026-12-29T09:00:00"))).toBe(false);
    expect(awaitingReplay({ ...match, time: undefined }, at("2026-12-14T08:00:00"))).toBe(true);
    expect(awaitingReplay({ ...match, status: "ended", recordingIds: ["aaa"] }, at("2026-12-15T09:00:00"))).toBe(false);
  });
});

describe("a match whose broadcast is over while the camera films on", () => {
  const ended = { ...match, notLive: undefined, status: "ended", recordingIds: ["aaa"] };

  it("has the promised text, while the API says so", () => {
    expect(REST_LATER_TEXT).toBe("Sändningen är avslutad. Hela matchen läggs upp efteråt.");
    expect(restComesLater({ ...ended, restLater: true })).toBe(true);
  });

  it("is never any other match, one that is on again, or one from an API that does not know of it", () => {
    expect(restComesLater(ended)).toBe(false);
    expect(restComesLater(match)).toBe(false);
    expect(restComesLater({ ...ended, status: "live", restLater: true })).toBe(false);
    expect(restComesLater(null)).toBe(false);
    // And it is not also waited for as one that was never sent
    expect(comesLater({ ...ended, restLater: true })).toBe(false);
    expect(awaitingReplay({ ...ended, restLater: true }, at("2026-12-15T09:00:00"))).toBe(false);
  });
});
