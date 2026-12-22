/**
 * The hall's scoreboard on its way from the video to the player: read out of
 * each segment, kept next to the recording, and handed out by the API.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { gunzipSync } from "node:zlib";
import { SCOREBOARD_UUID, readScoreboard, scoreboardOf } from "../scoreboard.js";
import { SegmentCollector } from "../segment-collector.js";
import { collectors, initServices, streamMeta } from "../state.js";
import graphicsRoutes from "../routes/graphics-routes.js";
import scoreboardRoutes from "../routes/scoreboard-routes.js";
import { config } from "../config.js";
import { GRAPHIC_VERSION } from "../graphics.js";
import { segment, sei } from "./scoreboard-fakes.js";

/** Everything the phone says, nothing of it new. */
const OLD = 90_000;
const says = (more: object = {}) => ({ v: 1, s: 1, h: [46, OLD], b: [41, OLD], p: [4, OLD], k: [43_200, 0, 100, OLD], ...more });
const of = (messages: Parameters<typeof segment>[0], options?: Parameters<typeof segment>[1]) => scoreboardOf(segment(messages, options), "p1_a.ts");

describe("reading a segment", () => {
  it("finds what the board shows, and says it once", () => {
    expect(of([says(), null, says(), says()])).toEqual({
      file: "p1_a.ts",
      last: 0.6,
      changes: [[-10, "synced", true], [-10, "own", 46], [-10, "opponent", 41], [-10, "period", 4], [-10, "clock", [43_200, 0, 100, -90]]],
    });
  });

  it("puts a change at the picture it was in, not the one that told of it", () => {
    const found = of([says(), says({ h: [48, 150] }), says({ h: [48, 350], b: [42, 1100] })])!;
    expect(found.changes.slice(5)).toEqual([[0.05, "own", 48], [-0.7, "opponent", 42]]);
  });

  it("tells of the clock only when the player's own counting would be wrong", () => {
    const running = (ms: number, age: number, hundredths: number, step = 100) => says({ k: [hundredths, -1, step, age], at: ms });
    const clocks = (found: ReturnType<typeof of>) => found!.changes.filter((c) => c[1] === "clock").map((c) => c[2]);
    // The same second told again, and the next one where it should be
    expect(clocks(of([running(0, 300, 6_200), running(200, 500, 6_200), running(400, 700, 6_200)]))).toHaveLength(1);
    expect(clocks(of([running(0, 0, 6_200), running(200, 0, 6_100)]))).toHaveLength(2);
    // It stops, and goes over to seconds and tenths
    expect(clocks(of([running(0, 0, 6_000), says({ k: [6_000, 0, 100, 0] }), running(0, 0, 5_999, 10)]))).toEqual([
      [6_000, -1, 100, 0], [6_000, 0, 100, 0.2], [5_999, -1, 10, 0.4],
    ]);
  });

  it("says when a figure cannot be read, and when the cameras are out of step", () => {
    const found = of([says(), says({ h: null, k: null, s: 0 })])!;
    expect(found.changes.slice(5)).toEqual([[0.2, "synced", false], [0.2, "own", null], [0.2, "clock", null]]);
  });

  it("carries frame-aligned match time through recomposed segments and stops it when sync is lost", () => {
    const first = of([says({ m: 12_000 }), says({ m: 12_200 }), says({ m: 12_400, s: 0 })]);
    expect(first?.matchAnchors).toEqual([[0, 12_000], [0.2, 12_200], [0.4, null]]);
    const replacement = of([null, says({ m: 12_000 }), says({ m: 12_200 })]);
    expect(replacement?.matchAnchors).toEqual([[0.2, 12_000], [0.4, 12_200]]);
    expect(of([says()])?.matchAnchors).toBeUndefined();
  });

  it("turns the teams around in an away match", () => {
    expect(of([says({ f: 1 })])!.changes.slice(1, 3)).toEqual([[-10, "own", 41], [-10, "opponent", 46]]);
  });

  it("counts from the first picture shown, also with B-frames and when the clock starts over", () => {
    expect(of([null, says({ h: [47, 0] }), says({ h: [47, 200] })], { order: [2, 0, 1] })!.changes[1]).toEqual([0, "own", 47]);
    const found = of([null, null, says({ h: [47, 0] })], { startPts: 2 ** 33 - 18_000 })!;
    expect(found).toMatchObject({ last: 0.4 });
    expect(found.changes[1]).toEqual([0.4, "own", 47]);
  });

  it("reads past other messages, also ones H.264 had to escape", () => {
    const ours = sei(JSON.stringify(says()));
    // Another kind of message, four zeros long, in the same unit before ours
    expect(of([Buffer.concat([Buffer.from([6, 1, 4, 0, 0, 3, 0, 0]), ours.subarray(1)])])?.changes[1]).toEqual([-10, "own", 46]);
    expect(of([sei("{}", Buffer.alloc(16))])).toBeNull();
  });

  it("leaves out what makes no sense", () => {
    expect(of([says({ h: [-1, 0], b: ["41", 0], p: [4.5, 0], k: [1, 2, 3, 4] })])).toBeNull();
    expect(of([says({ h: [1000, 0], k: [100, 1, 100, -5] })])!.changes.map((c) => c[1])).toEqual(["synced", "opponent", "period"]);
    expect(of(["not json", "[]", "null", JSON.stringify({ ...says(), v: 2 })])).toBeNull();
  });

  it("is null for an ordinary segment, and for anything that is not one", () => {
    expect(of([null, null])).toBeNull();
    for (const junk of [Buffer.alloc(0), Buffer.from("picture"), Buffer.alloc(188 * 3, 0x47), Buffer.alloc(1000, 0xff), segment([says()]).subarray(0, 300)]) {
      expect(() => scoreboardOf(junk, "x.ts")).not.toThrow();
    }
    expect(SCOREBOARD_UUID).toHaveLength(16);
  });
});

// --- From the collector to the player ---

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never;
const VIEWER = { "x-api-key": config.API_KEY };

let files: Map<string, string | Buffer>;
let feed: Record<string, Buffer>;
let vods: object[];
let failing: boolean;
const storage = {
  uploadBuffer: async (key: string, body: string | Buffer) => {
    if (failing && key.endsWith(".scoreboard.json")) throw new Error("storage is away");
    files.set(key, body);
  },
  readFileIfExists: async (key: string) => files.get(key)?.toString() ?? null,
  readVodIndex: async () => vods,
};
const collector = (part = 1, recovered: { filename: string; duration: number; savedAt: number }[] = []) =>
  new SegmentCollector("s1", "http://restreamer.invalid", storage as never, log, part, recovered);
const stored = (part = 1) => readScoreboard(storage as never, "s1", part);

beforeEach(() => {
  files = new Map();
  feed = {};
  vods = [];
  failing = false;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const name = String(url).split("/").at(-1)!;
    if (name.endsWith(".ts")) return new Response(new Uint8Array(feed[name]));
    return new Response(["#EXTM3U", ...Object.keys(feed).flatMap((n) => ["#EXTINF:2.0,", n])].join("\n"));
  }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  streamMeta.clear();
  collectors.clear();
});

describe("while filming", () => {
  it("keeps the figures next to the recording, and stores nothing for a match without them", async () => {
    const c = collector();
    feed["a0.ts"] = segment([null]);
    await c.pollOnce();
    await c.stop();
    expect([...files.keys()].filter((k) => k.includes("scoreboard"))).toEqual([]);

    feed["a1.ts"] = segment([says()]);
    await c.stop();
    expect((await stored()).map((r) => r.file)).toEqual(["p1_a1.ts"]);
  });

  it("goes on from what was stored when the server restarts", async () => {
    const before = collector();
    feed["a0.ts"] = segment([says()]);
    await before.pollOnce();

    const after = collector(1, [{ filename: "a0.ts", duration: 2, savedAt: 1 }]);
    feed["a1.ts"] = segment([says()]);
    await after.pollOnce();
    expect(after.getScoreboard().map((r) => r.file)).toEqual(["p1_a0.ts", "p1_a1.ts"]);
    expect(await stored()).toHaveLength(2);
  });

  it("never costs the recording anything when storage says no, and tries again", async () => {
    const c = collector();
    failing = true;
    feed["a0.ts"] = segment([says()]);
    await c.pollOnce();
    expect(files.has("s1/p1_a0.ts")).toBe(true);
    expect(await stored()).toEqual([]);
    failing = false;
    expect(await c.stop()).toBe("s1/p1.m3u8");
    expect(await stored()).toHaveLength(1);
  });
});

describe("the API", () => {
  let app: FastifyInstance;
  beforeEach(async () => {
    initServices({} as never, storage as never, {} as never);
    app = Fastify();
    await app.register(scoreboardRoutes);
    await app.register(graphicsRoutes);
  });
  afterEach(() => app.close());

  it("is behind the viewers' code", async () => {
    for (const url of ["/api/streams/s1/scoreboard", "/api/vod/s1/scoreboard"]) expect((await app.inject({ url })).statusCode).toBe(401);
  });

  it("gives a live match what is new since last time", async () => {
    streamMeta.set("s1", { name: "", createdAt: "", partNumber: 1, periodNumber: 1, completedParts: [], homeTeam: "Hemmalaget", awayTeam: "Gästerna" });
    const ask = async (after = "") => (await app.inject({ url: `/api/streams/s1/scoreboard?after=${after}`, headers: VIEWER })).json();
    expect(await ask()).toEqual({ teams: { own: "Hemmalaget", opponent: "Gästerna" }, graphics: { theme: "standard", version: GRAPHIC_VERSION }, recordings: { s1: [] }, next: "0.0" });

    const c = collector();
    collectors.set("s1", c);
    feed["a0.ts"] = segment([says()]);
    await c.pollOnce();
    const first = await ask("0.0");
    expect(first.recordings.s1).toHaveLength(1);
    feed["a1.ts"] = segment([says()]);
    await c.pollOnce();
    expect((await ask(first.next)).recordings.s1.map((r: { file: string }) => r.file)).toEqual(["p1_a1.ts"]);

    // The match goes on in a new part: from its beginning
    feed = { "b0.ts": segment([says()]) };
    const next = collector(2);
    collectors.set("s1", next);
    await next.pollOnce();
    expect((await ask(first.next)).recordings.s1.map((r: { file: string }) => r.file)).toEqual(["p2_b0.ts"]);
    expect((await ask("nonsense")).next).toBe("2.1");
    expect((await app.inject({ url: "/api/streams/other/scoreboard", headers: VIEWER })).statusCode).toBe(404);
  });

  it("publishes manual cards to a caught-up viewer and preserves them on restart and replay", async () => {
    const root = "/api/admin/graphics";
    const url = `${root}/streams/s1/card`;
    const post = () => app.inject({ method: "POST", url, headers: VIEWER });
    const ask = async (after = "") => (await app.inject({ url: `/api/streams/s1/scoreboard?after=${after}`, headers: VIEWER })).json();
    const meta = { name: "", createdAt: "", partNumber: 1, periodNumber: 1, completedParts: [],
      homeTeam: "Hemmalaget", awayTeam: "Gästerna", deviceId: "private-device" };
    streamMeta.set("s1", meta);
    const c = collector();
    collectors.set("s1", c);
    c.start();
    try {
      expect((await app.inject({ method: "POST", url })).statusCode).toBe(401);
      expect((await post()).json()).toMatchObject({ error: "stream_not_live", message: expect.any(String) });
      feed["a0.ts"] = segment([says({ h: null, b: null })]);
      await c.pollOnce();
      expect((await app.inject({ url: root, headers: VIEWER })).json().streams).toEqual([
        { id: "s1", own: "Hemmalaget", opponent: "Gästerna", cameraControlled: false },
      ]);
      expect((await post()).json()).toMatchObject({ error: "score_unavailable", message: expect.any(String) });
      feed["a1.ts"] = segment([says()]);
      feed["a2.ts"] = segment([says({ h: null, b: null })]);
      await c.pollOnce();
      streamMeta.set("s1", { ...meta, graphics: { theme: "standard", version: GRAPHIC_VERSION, cameraControlled: true } });
      expect((await app.inject({ url: root, headers: VIEWER })).json().streams[0].cameraControlled).toBe(true);
      expect((await post()).json().error).toBe("camera_controlled");
      expect((await stored()).filter(({ card }) => card)).toHaveLength(0);
      streamMeta.set("s1", meta);
      const { next } = await ask();
      failing = true;
      expect((await post()).statusCode).toBe(503);
      expect((await ask(next)).cards).toBeUndefined();
      failing = false;
      expect((await post()).json()).toEqual({ file: "p1_a1.ts" });
      expect(await ask(next)).toMatchObject({ recordings: { s1: [] }, cards: { s1: ["p1_a1.ts"] }, next });
      expect((await ask()).recordings.s1[1]).not.toHaveProperty("card");
      expect((await post()).json()).toEqual({ file: "p1_a1.ts" });
      expect((await stored()).filter(({ card }) => card).map(({ file }) => file)).toEqual(["p1_a1.ts"]);
      feed["a3.ts"] = segment([says({ h: null, b: null })]);
      await c.pollOnce();
      expect((await post()).json().error).toBe("score_unavailable");
    } finally {
      await c.stop();
    }

    const recovered = collector(1, await SegmentCollector.readCheckpoint(storage as never, "s1", 1));
    collectors.set("s1", recovered);
    await recovered.pollOnce();
    expect((await ask()).cards).toEqual({ s1: ["p1_a1.ts"] });
    streamMeta.set("s1", { ...meta, pausedAt: "now" });
    expect((await post()).json().error).toBe("stream_not_live");
    expect((await app.inject({ url: root, headers: VIEWER })).json().streams).toEqual([]);
    vods = [{ id: "s1", createdAt: "2026-12-12T12:00:00Z", pauses: [{ n: 1, type: "period" }] }];
    const replay = await app.inject({ url: "/api/vod/s1/scoreboard", headers: VIEWER });
    expect(replay.json().cards).toEqual({ s1: ["p1_a1.ts"] });
  });

  it("gives a replay every part of every recording in the film, packed", async () => {
    const entry = { matchTitle: "", location: "", homeTeam: "Hemmalaget", awayTeam: "Gästerna", matchDate: "", cameraName: "", hlsUrl: "" };
    vods = [
      { ...entry, id: "s1", createdAt: "2026-12-12T12:00:00Z", pauses: [{ n: 1, type: "period" }] },
      { ...entry, id: "s2", createdAt: "2026-12-12T13:00:00Z", continues: "s1" },
    ];
    const records = (part: number, n: number) => JSON.stringify(Array.from({ length: n }, (_, i) => ({ file: `p${part}_${i}.ts`, last: 1, changes: [] })));
    files.set("s1/p1.scoreboard.json", records(1, 60));
    files.set("s1/p2.scoreboard.json", records(2, 1));
    files.set("s2/p1.scoreboard.json", "broken");

    const res = await app.inject({ url: "/api/vod/s1/scoreboard", headers: { ...VIEWER, "accept-encoding": "gzip, br" } });
    expect(res.headers["content-encoding"]).toBe("gzip");
    const answer = JSON.parse(gunzipSync(res.rawPayload).toString());
    expect(answer.graphics).toEqual({ theme: "standard", version: GRAPHIC_VERSION });
    expect(answer.recordings.s1).toHaveLength(61);
    expect(answer.recordings.s2).toEqual([]);
    expect((await app.inject({ url: "/api/vod/s1/scoreboard", headers: VIEWER })).json()).toEqual(answer);
    expect((await app.inject({ url: "/api/vod/none/scoreboard", headers: VIEWER })).statusCode).toBe(404);
  });
});
