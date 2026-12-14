/**
 * Receiving a phone's recording (#285, #288, #292, #295, #298): who may, what
 * is needed, and what happens when things go wrong on the way. Through the real
 * routes; the video is made up here and real in recording-e2e.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { ADMIN, Platform } from "./film-fakes.js";
import { camera, phoneRecording, recordingStorage, type FakeStorage, type PhonePart } from "./recording-fakes.js";
import { clipsByStream, deletedMarks, guestSpaces, initServices, matches, minio, oscManager, pendingClips, recordings, restreamer } from "../state.js";
import { BadPiece, type repackPiece } from "../recording-repack.js";
import { ABANDONED_MS, KEEP_AFTER_SWAP_MS } from "../recordings.js";
import type { Film } from "../films.js";

vi.mock("../mp4-converter.js", () => ({
  convertSegmentsToMp4: vi.fn(async (s: { key: string }[]) => Buffer.from(`mp4 ${s.map((x) => x.key).join()}`)),
  extractThumbnail: vi.fn(async () => Buffer.from("jpg")),
  extractSegmentFrame: vi.fn(async () => Buffer.from("jpg")),
}));

const START = Date.parse("2026-12-12T12:00:00.000Z");
const DAY = 24 * 3600;
let p: Platform;
let real: FakeStorage;
let phone: { "x-device-token": string };
let other: { "x-device-token": string };
/** Pieces repackaged, by their content. */
let repacked: string[];
let bad: Set<string>;

/** Repackages made-up pieces: their content is "<start> <duration>". */
const fakeRepack: typeof repackPiece = async (_init, path) => {
  const text = readFileSync(path, "utf8").trim();
  repacked.push(text);
  if (bad.has(text)) throw new BadPiece("trasig");
  const [start, duration] = text.split(" ").map(Number);
  return Array.from({ length: duration / 2 }, (_, i) => ({ data: Buffer.from(`phone ${start + i * 2}`), start: start + i * 2, duration: 2, frames: 60, sound: 2 }));
};
const useFakes = () => { (recordings["services"] as { repack?: unknown }).repack = fakeRepack; };

beforeEach(async () => {
  repacked = [];
  bad = new Set();
  p = new Platform();
  real = recordingStorage();
  p.storage = real as never;
  await p.start(new Date(START).toISOString());
  for (const how of ["log", "info", "warn", "error"] as const) vi.spyOn(console, how).mockImplementation(() => {});
  phone = camera(real, "cam-1");
  other = camera(real, "cam-2");
  useFakes();
});
afterEach(async () => {
  await recordings.idle();
  await p.stop();
  vi.restoreAllMocks();
});

const part = (from: number, seconds: number, ended = "stop"): PhonePart => ({
  from, seconds, ended,
  data: {
    init: Buffer.from("header"),
    pieces: Array.from({ length: Math.ceil(seconds / 10) }, (_, i) => {
      const duration = Math.min(10, seconds - i * 10);
      return { start: i * 10, duration, data: Buffer.from(`${i * 10} ${duration}`) };
    }),
  },
});
const iso = (s: number) => new Date(START + s * 1000).toISOString();
const clip = (id: string, s: number, team = "own") => ({ id, type: "clip", at: iso(s), team });

type Phone = ReturnType<typeof phoneRecording>;
const send = (rec: Phone, more: object = {}, headers: Record<string, string> = phone) =>
  p.call("POST", "/api/recordings", { ...rec.manifest, sentAt: p.iso(), ...more }, headers);
const status = (rec: Phone, headers: Record<string, string> = phone) => p.call("GET", `/api/recordings/${rec.manifest.recordingId}`, undefined, headers);
const complete = (rec: Phone, scope: unknown = "all", headers: Record<string, string> = phone) =>
  p.call("POST", `/api/recordings/${rec.manifest.recordingId}/complete`, { scope }, headers);
const upload = (rec: Phone) => { for (const [name, data] of rec.files) real.files.set(`uploads/${rec.manifest.recordingId}/${name}`, data); };
const index = (id: string) => real.files.get(`${id}/index.m3u8`)!.toString();

/** A broadcast of 60 s by the phone, whole unless told otherwise. */
async function broadcast(body: object = {}): Promise<string> {
  const { id } = (await p.open({ name: "Läktaren", deviceId: "phone-1", team: "Hemmalaget", opponent: "Gästerna", ...body }, phone)).body;
  await p.film(id, 60);
  await p.end(id);
  return id;
}
const recordingOf = (id: string, more: object = {}) =>
  phoneRecording(START, [part(0, 60)], { streamIds: [id], liveQuality: "high", events: [{ id: "l", type: "live", at: iso(0), streamId: id }], ...more });

describe("who may send a recording", () => {
  it("is the camera that filmed, and nobody after it", async () => {
    const id = await broadcast();
    const rec = recordingOf(id, { liveQuality: "low" });
    expect((await send(rec, {}, {})).status).toBe(401);
    // Another camera's match
    expect(await send(rec, {}, other)).toMatchObject({ status: 403, body: { error: "not_yours" } });
    expect((await send(rec)).status).toBe(200);
    expect((await status(rec, other)).status).toBe(403);
    expect((await complete(rec, "all", other)).status).toBe(403);
    expect((await p.call("POST", `/api/recordings/${rec.manifest.recordingId}/upload-urls`, { files: ["p1/init.mp4"] }, other)).status).toBe(403);
    expect((await p.call("GET", "/api/admin/recordings", undefined, phone)).status).toBe(401);
    expect((await status(rec)).status).toBe(200);
  });

  it("is also a camera whose recording is from before cameras were noted, if the time is right", async () => {
    const id = await broadcast();
    real.vods = real.vods.map(({ cameraId: _, ...v }) => v);
    expect((await send(recordingOf(id), { startedAt: iso(-3 * DAY), endedAt: iso(-2 * DAY) })).status).toBe(403);
    expect((await send(recordingOf(id))).status).toBe(200);
  });
});

describe("the requests", () => {
  it("refuse what is wrong with a text in Swedish", async () => {
    const id = await broadcast();
    const rec = recordingOf(id, { liveQuality: "low" });
    expect(await send(rec, { version: 9 })).toMatchObject({ status: 400, body: { error: "invalid_manifest", message: /version/ as never } });
    expect((await status(rec)).status).toBe(404);
    expect((await p.call("GET", "/api/recordings/..%2F..%2Fconfig", undefined, phone)).status).toBe(400);
    await send(rec);
    const urls = (files: unknown) => p.call("POST", `/api/recordings/${rec.manifest.recordingId}/upload-urls`, { files }, phone);
    expect((await urls(["p1/00001.m4s", "../../config/matches.json"])).status).toBe(400);
    expect((await urls(["state/manifest.json"])).status).toBe(400);
    expect((await urls([])).status).toBe(400);
    expect((await urls(Array(201).fill("p1/init.mp4"))).status).toBe(400);
    expect((await urls(["p1/init.mp4"])).body).toMatchObject({
      contentType: "video/mp4",
      urls: { "p1/init.mp4": `https://storage.example.com/uploads/${rec.manifest.recordingId}/p1/init.mp4?type=video/mp4&for=86400` },
    });
    expect((await complete(rec, "some")).status).toBe(400);
  });

  it("can be sent again, and one held up on the way changes nothing", async () => {
    const id = await broadcast();
    const rec = recordingOf(id, { liveQuality: "low" });
    expect((await send(rec, { final: false })).body.need).toBe("all");
    expect((await complete(rec)).body.error).toBe("not_final");
    const first = await send(rec);
    expect((await send(rec)).body).toEqual(first.body);
    await send(rec, { final: false, parts: [] });
    expect((await status(rec)).body.missing).toEqual([...rec.files.keys()]);
  });

  it("count a file only when it has the right size", async () => {
    const id = await broadcast();
    const rec = recordingOf(id, { liveQuality: "low" });
    await send(rec);
    upload(rec);
    real.files.set(`uploads/${rec.manifest.recordingId}/p1/00003.m4s`, Buffer.from("kort"));
    expect((await status(rec)).body.missing).toEqual(["p1/00003.m4s"]);
    expect(await complete(rec)).toMatchObject({ status: 409, body: { state: "waiting", missing: ["p1/00003.m4s"] } });
  });
});

describe("whether the recording is needed (#288)", () => {
  it("is not when the broadcast was whole and as good", async () => {
    const id = await broadcast();
    const rec = recordingOf(id);
    expect((await send(rec)).body).toMatchObject({ state: "not_needed", need: "none", missing: [], streamId: id });
    expect((await status(rec)).body.state).toBe("not_needed");
  });

  it("is told only when the match is over", async () => {
    const id = await broadcast();
    expect((await send(recordingOf(id), { final: false })).body).toMatchObject({ state: "waiting", need: "all" });
  });

  it.each([
    ["sending was lost", { events: [{ id: "d", type: "drop", at: iso(30) }] }],
    ["the quality was forced down", { events: [{ id: "d", type: "reduced", at: iso(30) }] }],
    ["the recording is better", { liveQuality: "medium" }],
    ["the broadcast's quality is unknown", { liveQuality: null }],
    ["a highlight never became a clip", { events: [clip("press-0001", 30)] }],
  ])("is when %s", async (_why, more) => {
    const id = await broadcast();
    expect((await send(recordingOf(id, more))).body).toMatchObject({ state: "waiting", need: "all" });
  });

  it("is when the broadcast has a gap, a pending highlight or less than the phone", async () => {
    const { id } = (await p.open({ name: "Läktaren", deviceId: "phone-1" }, phone)).body;
    await p.film(id, 20);
    p.wait(20);
    await p.film(id, 20, { restart: true });
    await p.end(id);
    expect(real.vod(id).gaps).toHaveLength(1);
    expect((await send(recordingOf(id))).body.need).toBe("all");

    real.vods = real.vods.map((v) => ({ ...v, gaps: undefined }));
    const longer = phoneRecording(START, [part(0, 60), part(100, 60)], { streamIds: [id], liveQuality: "high" });
    expect((await send(longer)).body.need).toBe("all");
  });

  it("is when the platform cannot tell, and an unreadable index is never taken for a deleted match", async () => {
    const id = await broadcast();
    real.files.delete(`${id}/p1.timeline.json`);
    expect((await send(recordingOf(id))).body.need).toBe("all");

    const rec = recordingOf(id, { recordingId: "1f7c8a52-3b1d-4c6e-9a70-5d2e8b4f1c33" });
    vi.spyOn(real, "readVodIndex").mockRejectedValueOnce(new Error("storage is away"));
    expect((await send(rec)).status).toBe(500);
    expect((await send(rec)).body.state).toBe("waiting");
  });
});

describe("a deleted match", () => {
  it("is answered, also when it was deleted before the phone asked", async () => {
    const id = await broadcast();
    await p.call("DELETE", `/api/vod/${id}`);
    const rec = recordingOf(id);
    expect((await send(rec)).body).toMatchObject({ state: "deleted", need: "none", missing: [] });
    expect([...real.files.keys()].filter((k) => k.startsWith("uploads/"))).toEqual([]);
  });

  it("stops a replay being made of it, and what was written goes", async () => {
    const id = await broadcast();
    const rec = recordingOf(id, { liveQuality: "low" });
    await send(rec);
    upload(rec);
    const deleting = new Promise<void>((resolve) => {
      (recordings["services"] as { repack?: unknown }).repack = async (...args: Parameters<typeof repackPiece>) => {
        if (repacked.length === 2) await p.call("DELETE", `/api/vod/${id}`).then(() => resolve());
        return fakeRepack(...args);
      };
    });
    await complete(rec);
    await deleting;
    await recordings.idle();
    expect((await status(rec)).body.state).toBe("deleted");
    expect([...real.files.keys()].filter((k) => k.includes(id) || k.startsWith("uploads/"))).toEqual([]);
    expect(real.vods).toEqual([]);
  });
});

describe("when something goes wrong", () => {
  const presses = [clip("press-0001", 20), clip("press-0002", 40, "opponent")];
  /** What viewers have: the film, the clips, the opponent's, without the moments of the making. */
  const result = async () => JSON.stringify({
    files: [...real.files].filter(([k]) => !k.startsWith("uploads/") && !/^(config\/recordings|vod-index|stream-meta|guest-spaces\.json)/.test(k))
      .map(([k, v]) => `${k} ${v}`).sort(),
    vods: real.vods.map(({ localRecording: _, ...v }) => v),
    guests: (await guestSpaces.list()).map((s) => s.clips),
    pending: await pendingClips.list(),
  });

  it.each([["", false], [", with the match lost from the index", true]])("ends the same however many times it is cut off, at any write%s", async (_how, lost) => {
    const id = await broadcast();
    if (lost) real.vods = [];
    const rec = recordingOf(id, { liveQuality: "low", events: presses });
    await send(rec);
    upload(rec);
    const start = new Map(real.files);
    const run = async () => {
      // A new process: nothing is remembered but what is in storage.
      initServices(restreamer, minio, oscManager);
      useFakes();
      clipsByStream.clear();
      await recordings.resume();
      await recordings.idle();
    };
    await complete(rec);
    await recordings.idle();
    const whole = [...real.files];
    const expected = await result();
    expect((await status(rec)).body.state).toBe("done");
    const [space] = await guestSpaces.list();

    // How many writes the work takes, then cut off at each of them
    const reset = () => { real.files.clear(); for (const [k, v] of start) real.files.set(k, v); };
    expect(whole.length).toBeGreaterThan(start.size);
    let cut = 0;
    let done = false;
    while (!done) {
      reset();
      let writes = 0;
      let broken = false;
      real.failing = (what, key) => {
        if (what !== "write" || key === "config/recordings.json") return;
        if (broken || writes++ === cut) {
          broken = true;
          throw new Error("the process is gone");
        }
      };
      initServices(restreamer, minio, oscManager);
      useFakes();
      await complete(rec);
      await recordings.idle();
      real.failing = null;
      done = !broken;
      if (broken) {
        // Until the swap the old replay is whole, and after it the new one is
        expect([...index(id).matchAll(/^p.*$/gm)].every(([f]) => real.files.has(`${id}/${f}`))).toBe(true);
        await run();
      }
      expect((await status(rec)).body.state).toBe("done");
      const now = await result();
      const spaceNow = (await guestSpaces.list())[0].id;
      expect(JSON.parse(now.replaceAll(spaceNow, "SPACE"))).toEqual(JSON.parse(expected.replaceAll(space.id, "SPACE")));
      cut++;
    }
    expect(cut).toBeGreaterThan(40);
  }, 60_000);

  it("does not repackage again what was done before a restart", async () => {
    const id = await broadcast();
    const rec = phoneRecording(START, [part(0, 300)], { streamIds: [id], liveQuality: "low" });
    await send(rec);
    upload(rec);
    real.failing = (what, key) => { if (what === "write" && /_0002200\.ts$/.test(key)) throw new Error("the process is gone"); };
    await complete(rec);
    await recordings.idle();
    expect(repacked).toHaveLength(22);
    real.failing = null;
    initServices(restreamer, minio, oscManager);
    useFakes();
    await recordings.resume();
    await recordings.idle();
    expect((await status(rec)).body.state).toBe("done");
    expect(repacked.length).toBe(22 + 10);
  });

  it("uses the broadcast for a piece that is broken", async () => {
    const id = await broadcast();
    const long = phoneRecording(START, [part(0, 60), part(62, 138)], {
      streamIds: [id], liveQuality: "low", events: [{ id: "l", type: "live", at: iso(0), streamId: id }],
    });
    bad.add("20 10"); // in both parts
    await send(long);
    upload(long);
    await complete(long);
    await recordings.idle();
    expect((await status(long)).body).toMatchObject({ state: "done" });
    const names = index(id).split("\n").filter((l) => l && !l.startsWith("#"));
    const hole = names.slice(10, 15);
    expect(hole.every((n) => n.startsWith("p1_"))).toBe(true);
    expect(names.filter((n) => n.startsWith("p1_"))).toHaveLength(5);
  });

  it("keeps the old replay when the new one is not good enough, and can be asked again", async () => {
    const id = await broadcast();
    const rec = recordingOf(id, { liveQuality: "low" });
    const before = index(id);
    const vod = JSON.stringify(real.vods);
    for (const d of ["0 10", "10 10", "20 10"]) bad.add(d);
    await send(rec);
    upload(rec);
    await complete(rec);
    await recordings.idle();
    const failed = (await status(rec)).body;
    expect(failed).toMatchObject({ state: "failed", missing: [] });
    expect(failed.error).toMatch(/^Bara 0:30 av 1:00/);
    expect(index(id)).toBe(before);
    expect(JSON.stringify(real.vods)).toBe(vod);
    expect((await p.call("GET", "/api/admin/recordings")).body[0]).toMatchObject({ state: "failed", error: failed.error, homeTeam: "Hemmalaget" });
  });

  it("asks the phone again for a file that has gone", async () => {
    const id = await broadcast();
    const rec = recordingOf(id, { liveQuality: "low" });
    await send(rec);
    upload(rec);
    (recordings["services"] as { repack?: unknown }).repack = async (...args: Parameters<typeof repackPiece>) => {
      real.files.delete(`uploads/${rec.manifest.recordingId}/p1/00005.m4s`);
      return fakeRepack(...args);
    };
    await complete(rec);
    await recordings.idle();
    expect((await status(rec)).body).toMatchObject({ state: "waiting", missing: ["p1/00005.m4s"] });
    upload(rec);
    useFakes();
    await complete(rec);
    await recordings.idle();
    expect((await status(rec)).body.state).toBe("done");
  });

  it("waits for a broadcast that is still on", async () => {
    const { id } = (await p.open({ name: "Läktaren", deviceId: "phone-1" }, phone)).body;
    await p.film(id, 60);
    const rec = recordingOf(id);
    await send(rec);
    upload(rec);
    await complete(rec);
    await recordings.idle();
    expect((await status(rec)).body.state).toBe("processing");
    expect(repacked).toEqual([]);
    await p.end(id);
    await recordings.resume();
    await recordings.idle();
    expect((await status(rec)).body.state).toBe("done");
  });
});

describe("a match the platform has lost without anyone deleting it", () => {
  const playing = (id: string) => index(id).split("\n").filter((l) => l && !l.startsWith("#"));
  const run = async (rec: Phone) => {
    expect((await send(rec)).body).toMatchObject({ state: "waiting", need: "all" });
    upload(rec);
    await complete(rec, "clips");
    await recordings.idle();
    await complete(rec);
    await recordings.idle();
    const { body } = await status(rec);
    if (body.state === "processing") {
      p.wait(400); // no replay will come from the broadcast; that is given five minutes
      await recordings.resume();
      await recordings.idle();
    }
    expect((await status(rec)).body).toMatchObject({ state: "done", error: null });
  };
  const presses = [clip("press-0001", 20), clip("press-0002", 40, "opponent"), { id: "s", type: "result", at: iso(59), home: 61, away: 58 }];

  it("gets its replay from the phone, under the stream's own id, with every highlight", async () => {
    const matchId = await p.match();
    p.wait(3600);
    const waiting = { streamId: "ab12cd34", createdAt: iso(50) };
    await pendingClips.add({ ...waiting, clientId: "press-0001", team: "own", pressedAt: iso(20) });
    await pendingClips.add({ ...waiting, clientId: "press-0003", team: "own", pressedAt: iso(50), label: "Bara här" });
    // Not even whole: the phone was asked before it knew
    const rec = recordingOf("ab12cd34", { liveQuality: "high", events: presses });
    await run(rec);
    expect((await status(rec)).body.streamId).toBe("ab12cd34");
    const [film] = (await p.call("GET", "/api/vod")).body as Film[];
    expect(film).toMatchObject({ id: "ab12cd34", matchId, durationSeconds: 60, createdAt: iso(0), result: { home: 61, away: 58 } });
    expect(real.vod("ab12cd34").cameraId).toBe("cam-1");
    expect(playing("ab12cd34")).toHaveLength(30);
    expect(real.clips.map((c) => [c.clientId, c.streamId]).sort()).toEqual([["press-0001", "ab12cd34"], ["press-0003", "ab12cd34"]]);
    expect((await guestSpaces.list()).flatMap((x) => x.clips.map((c) => c.clientId))).toEqual(["press-0002"]);
    expect(await pendingClips.list()).toEqual([]);
  });

  it("uses what the broadcast left, for the phone's holes and the clips there are", async () => {
    const id = await broadcast();
    const made = (await p.call("POST", `/api/streams/${id}/clip`, { clientId: "press-0001", timestamp: iso(20) }, phone)).body;
    real.vods = [];
    bad.add("30 10");
    const long = phoneRecording(START, [part(0, 60), part(62, 138)], {
      streamIds: [id], liveQuality: "high", events: [{ id: "l", type: "live", at: iso(0), streamId: id }, ...presses],
    });
    await run(long);
    expect(playing(id).filter((f) => f.startsWith("p1_"))).toHaveLength(5);
    expect(real.clips).toHaveLength(1);
    expect(real.clips[0]).toMatchObject({ id: made.id, streamId: id });
    expect(real.clips[0].startSegment).toMatch(/^p1001_/);
  });

  it.each([[0, "first"], [1, "second"]])("puts the lost recording back in its film (%i, the %s)", async (which) => {
    const ids = [await broadcast(), ""];
    p.wait(10);
    const { id } = (await p.open({ name: "Läktaren", deviceId: "phone-1", team: "Hemmalaget", opponent: "Gästerna" }, phone)).body;
    ids[1] = id;
    await p.film(id, 60);
    await p.end(id);
    expect(real.vod(id).continues).toBe(ids[0]);
    clipsByStream.clear();
    const { streamMeta } = await import("../state.js");
    streamMeta.clear();
    real.vods = real.vods.filter((v) => v.id !== ids[which]);
    await run(phoneRecording(START, [part(0, 130)], {
      streamIds: ids, liveQuality: "high",
      events: [{ id: "l1", type: "live", at: iso(0), streamId: ids[0] }, clip("press-0001", 20), { id: "l2", type: "live", at: iso(70), streamId: ids[1] }, clip("press-0004", 100)],
    }));
    const films = (await p.call("GET", "/api/vod")).body as Film[];
    expect(films.map((f) => f.recordingIds)).toEqual([ids]);
    expect(films[0].durationSeconds).toBe(130);
    expect([...playing(ids[0]), ...playing(ids[1])]).toHaveLength(65);
    expect(real.clips.map((c) => [c.clientId, c.streamId]).sort()).toEqual([["press-0001", ids[0]], ["press-0004", ids[1]]]);
  });

  it.each([
    ["while its pieces are repackaged", /_0000300\.ts$/],
    ["while the new playlist is written", /\/index\.m3u8$/],
    ["just after the plan is made", /state\/plan\.json$/],
  ])("loses nothing when the entry disappears %s", async (_when, at) => {
    const id = await broadcast();
    const matchId = real.vod(id).matchId;
    const rec = recordingOf(id, { liveQuality: "low", events: [{ id: "l", type: "live", at: iso(0), streamId: id }, ...presses] });
    await send(rec);
    upload(rec);
    real.failing = (what, key) => { if (what === "write" && at.test(key)) real.vods = []; };
    await complete(rec);
    await recordings.idle();
    real.failing = null;
    expect((await status(rec)).body.state).toBe("done");
    expect(real.vods).toHaveLength(1);
    expect(real.vod(id)).toMatchObject({ id, matchId, cameraId: "cam-1", durationSeconds: 60, localRecording: { id: rec.manifest.recordingId } });
    expect(playing(id).every((f) => f.startsWith("p1001_") && real.files.has(`${id}/${f}`))).toBe(true);
    expect(real.clips).toHaveLength(1);
    for (const name of rec.files.keys()) expect(real.files.has(`uploads/${rec.manifest.recordingId}/${name}`)).toBe(true);
  });

  it("is still deleted when the deletion is noted, though the entry was lost", async () => {
    const id = await broadcast();
    const rec = recordingOf(id, { liveQuality: "low" });
    await send(rec);
    upload(rec);
    await complete(rec, "clips");
    await recordings.idle();
    real.vods = [];
    await deletedMarks.mark("stream", [id]);
    await complete(rec);
    await recordings.idle();
    expect((await status(rec)).body.state).toBe("deleted");
    expect(real.vods).toEqual([]);
    expect([...real.files.keys()].filter((k) => k.startsWith("uploads/") || k.startsWith(`${id}/`))).toEqual([]);
  });

  it("keeps its files past the seven days, while the replay is missing", async () => {
    const id = await broadcast();
    const rec = recordingOf(id, { liveQuality: "low" });
    await send(rec);
    upload(rec);
    await complete(rec);
    await recordings.idle();
    const vods = real.vods;
    const files = [...real.files.keys()].filter((k) => k.startsWith("uploads/") || k.startsWith(`${id}/`));
    real.vods = [];
    p.wait(8 * DAY);
    await recordings.sweep();
    expect(files.every((k) => real.files.has(k))).toBe(true);
    real.vods = vods;
    await recordings.sweep();
    expect([...real.files.keys()].filter((k) => k.startsWith("uploads/"))).toEqual([]);
  });

  it("never takes a name the platform did not make for a recording's folder", async () => {
    const rec = recordingOf("config", { events: presses });
    await run(rec);
    const { streamId } = (await status(rec)).body;
    expect(streamId).toMatch(/^[0-9a-f]{8}$/);
    expect([...real.files.keys()].filter((k) => k.startsWith("config/")).sort()).not.toContain("config/index.m3u8");
  });
});

describe("highlights that are not to come back", () => {
  it("are a deleted one of the opponent's, and any when the space has expired", async () => {
    const id = await broadcast();
    const pressed = (await p.call("POST", `/api/streams/${id}/clip`, { clientId: "press-0002", timestamp: iso(40), team: "opponent" }, phone)).body;
    await p.call("DELETE", `/api/admin/guest-spaces/${pressed.guestSpaceId}/clips/${pressed.id}`);
    const rec = recordingOf(id, { liveQuality: "low", events: [clip("press-0002", 40, "opponent"), clip("press-0003", 20)] });
    await send(rec);
    upload(rec);
    await complete(rec);
    await recordings.idle();
    expect((await guestSpaces.list()).flatMap((s) => s.clips)).toEqual([]);
    expect(real.clips.map((c) => c.clientId)).toEqual(["press-0003"]);
  });

  it("are the opponent's more than 14 days after the match", async () => {
    const id = await broadcast();
    const rec = recordingOf(id, { liveQuality: "low", events: [clip("press-0002", 40, "opponent"), clip("press-0003", 20)] });
    p.wait(15 * DAY);
    await send(rec, { sentAt: p.iso() });
    upload(rec);
    await complete(rec);
    await recordings.idle();
    expect((await status(rec)).body.state).toBe("done");
    expect(await guestSpaces.list()).toEqual([]);
    expect(real.clips).toHaveLength(1);
  });
});

describe("a match that was never broadcast (#298)", () => {
  const local = (more: object = {}, from = 0) => phoneRecording(START, [part(from, 60, "pause"), part(from + 100, 60)], {
    mode: "local", liveQuality: null,
    events: [
      { id: "p", type: "pause", at: iso(from + 60), pauseType: "period" }, { id: "r", type: "resume", at: iso(from + 100) },
      clip("press-0001", from + 30), clip("press-0002", from + 130, "opponent"),
      { id: "s1", type: "result", at: iso(from + 150), home: 50, away: 49 }, { id: "s2", type: "result", at: iso(from + 161), home: 61, away: 58 },
    ],
    ...more,
  });
  const make = async (rec: Phone, more: object = {}) => {
    const res = await send(rec, more);
    expect(res.body).toMatchObject({ state: "waiting", need: "all", streamId: null });
    upload(rec);
    await complete(rec, "clips");
    await recordings.idle();
    expect(real.vods.filter((v) => v.localRecording?.id === rec.manifest.recordingId)).toEqual([]);
    await complete(rec);
    await recordings.idle();
    return (await status(rec)).body;
  };

  it("gets its replay, dated by the match, on the day's match with those teams", async () => {
    const matchId = await p.match();
    await matches.setNotLive(matchId, true);
    p.wait(2 * DAY);
    // Sent two days later from a phone whose clock is an hour off
    const done = await make(local(), { sentAt: p.iso(-3600_000) });
    expect(done).toMatchObject({ state: "done", error: null });

    const [film] = (await p.call("GET", "/api/vod")).body as Film[];
    expect(film).toMatchObject({
      id: done.streamId, matchId, matchDate: "2026-12-12", homeTeam: "Hemmalaget", awayTeam: "Gästerna", durationSeconds: 124,
      result: { home: 61, away: 58, setBy: "camera" }, createdAt: new Date(START + 3600_000).toISOString(),
      pauses: [{ n: 1, type: "period" }], cover: { source: "highlight" },
    });
    expect(real.vod(done.streamId)).toMatchObject({ cameraId: "cam-1", cameraName: "Läktaren" });
    const names = index(done.streamId).split("\n").filter((l) => l && !l.startsWith("#"));
    expect(names).toHaveLength(61);
    for (const n of names) expect(real.files.has(`${done.streamId}/${n}`)).toBe(true);
    const [space] = await guestSpaces.list();
    expect(space).toMatchObject({ matchId, result: { home: 61, away: 58 } });
    expect(Date.parse(space.endedAt!)).toBe(START + 3600_000 + 160_000);
    const match = (await p.call("GET", "/api/matches")).body.find((m: { id: string }) => m.id === matchId);
    expect(match).toMatchObject({ status: "ended", recordingIds: [done.streamId] });
    expect(match.notLive).toBeUndefined();
  });

  it("never overwrites the admin's result", async () => {
    const id = await broadcast();
    await p.call("PUT", `/api/vod/${id}/result`, { home: 60, away: 58 });
    const matchId = real.vod(id).matchId;
    const done = await make(local({ matchId }, 200));
    expect(real.vod(done.streamId).result).toBeUndefined();
    const films = (await p.call("GET", "/api/vod")).body as Film[];
    // The same camera and match: one film, with the admin's result
    expect(films).toHaveLength(1);
    expect(films[0]).toMatchObject({ recordingIds: [id, done.streamId], result: { home: 60, away: 58 } });
  });

  it("comes first in the film when it was filmed before one that is there", async () => {
    p.wait(400);
    const id = await broadcast();
    const matchId = real.vod(id).matchId;
    const done = await make(local({ matchId }));
    expect(((await p.call("GET", "/api/vod")).body as Film[]).map((f) => f.recordingIds)).toEqual([[done.streamId, id]]);
  });

  it("goes with the match when the admin deletes it", async () => {
    const rec = local();
    const done = await make(rec);
    expect((await p.call("DELETE", `/api/vod/${done.streamId}`)).status).toBe(204);
    expect((await status(rec)).body.state).toBe("deleted");
    expect([...real.files.keys()].filter((k) => k.startsWith("uploads/") || k.includes(done.streamId))).toEqual([]);
    expect(await deletedMarks.has("stream", rec.manifest.recordingId)).toBe(true);
  });
});

describe("how long uploads are kept (#295)", () => {
  const uploads = () => [...real.files.keys()].filter((k) => k.startsWith("uploads/")).length;

  it("is seven days for one that was not needed", async () => {
    const whole = recordingOf(await broadcast());
    await send(whole);
    expect(uploads()).toBe(1); // its manifest
    p.wait(KEEP_AFTER_SWAP_MS / 1000 + 60);
    await recordings.sweep();
    expect(uploads()).toBe(0);
    expect((await p.call("GET", "/api/admin/recordings")).body).toEqual([]);
    // A phone that comes back late is still told to delete its files
    expect((await status(whole)).body.state).toBe("not_needed");
  });

  it("is 30 days from when the phone was last heard of", async () => {
    const rec = recordingOf(await broadcast(), { liveQuality: "low" });
    await send(rec);
    const [first, ...rest] = rec.files;
    real.files.set(`uploads/${rec.manifest.recordingId}/${first[0]}`, first[1]);
    p.wait(29 * DAY);
    for (const [name, data] of rest.slice(0, 2)) real.files.set(`uploads/${rec.manifest.recordingId}/${name}`, data);
    await status(rec);
    p.wait(2 * DAY);
    await recordings.sweep();
    expect(uploads()).toBeGreaterThan(1);
    p.wait(ABANDONED_MS / 1000);
    await recordings.sweep();
    expect(uploads()).toBe(0);
    expect((await status(rec)).status).toBe(404);
  });

  it("never deletes a clip's picture because something could not be read", async () => {
    const id = await broadcast();
    const rec = recordingOf(id, { liveQuality: "low" });
    await send(rec);
    upload(rec);
    await complete(rec);
    await recordings.idle();
    // A highlight from an older app, whose press the phone knows nothing of, kept its old segments
    real.files.set(`clips/${id}/0123456789abcdef.m3u8`, Buffer.from("#EXTM3U\n#EXTINF:2,\np1_seg_00007.ts\n"));
    p.wait(8 * DAY);
    real.failing = (what, key) => { if (what === "read" && key.startsWith("clips/")) throw new Error("storage is away"); };
    await recordings.sweep();
    expect(real.files.has(`${id}/p1_seg_00003.ts`)).toBe(true);
    real.failing = null;
    await recordings.sweep();
    expect(real.files.has(`${id}/p1_seg_00003.ts`)).toBe(false);
    expect(real.files.has(`${id}/p1_seg_00007.ts`)).toBe(true);
  });
});

it("the admin sees what is on its way", async () => {
  const id = await broadcast();
  const rec = recordingOf(id, { liveQuality: "low" });
  await send(rec);
  const [row] = (await p.call("GET", "/api/admin/recordings", undefined, ADMIN)).body;
  expect(Object.keys(row).sort()).toEqual([
    "awayTeam", "cameraName", "error", "homeTeam", "matchDate", "matchId", "mode", "need", "receivedBytes", "recordingId", "state", "streamId", "totalBytes", "updatedAt",
  ]);
  expect(row).toMatchObject({ recordingId: rec.manifest.recordingId, streamId: id, state: "waiting", need: "all", receivedBytes: 0 });
});
