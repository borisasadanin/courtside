/**
 * Receiving a phone's recording (#285, #288, #292, #295, #298): who may, what
 * is needed, and what happens when things go wrong on the way. Through the real
 * routes; the video is made up here and real in recording-e2e.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { ADMIN, Platform } from "./film-fakes.js";
import { camera, phoneRecording, recordingStorage, type FakeStorage, type PhonePart } from "./recording-fakes.js";
import { clipsByStream, deletedMarks, guestSpaces, initServices, matches, minio, oscManager, pendingClips, recordings, restreamer, teams } from "../state.js";
import { sweepStreams } from "../routes/streams.js";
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
  return Array.from({ length: Math.ceil(duration / 2) }, (_, i) => {
    const seconds = Math.min(2, duration - i * 2);
    return { data: Buffer.from(`phone ${start + i * 2}`), start: start + i * 2, duration: seconds, frames: seconds * 30, sound: seconds };
  });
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

describe("abandoned broadcasts (#320)", () => {
  it.each(["paused", "missing"])("lets the phone replace a %s stream after the camera is gone", async (cause) => {
    const { id } = (await p.open({ name: "Läktaren", deviceId: "phone-1" }, phone)).body;
    await p.film(id, 60);
    if (cause === "paused") await p.pause(id);
    else p.processes.delete(id);
    p.wait(DAY);
    await sweepStreams(p.app.log);
    await p.settle();
    expect(real.vod(id).stoppedAt).toBeDefined();
    expect(p.count).toEqual({ active: 0, paused: 0 });
    expect(p.processes.has(id)).toBe(false);
    const rec = recordingOf(id, { liveQuality: "low" });
    expect((await send(rec)).body.need).toBe("all");
    upload(rec);
    await complete(rec);
    await recordings.idle();
    expect((await status(rec)).body.state).toBe("done");
    expect(real.vod(id).durationSeconds).toBe(60);
  });

  it("keeps a long pause when the camera is still checking in", async () => {
    const { id } = (await p.open({ name: "Läktaren", deviceId: "phone-1" }, phone)).body;
    await p.pause(id);
    for (let i = 0; i < 6; i++) {
      p.wait(30 * 60);
      expect((await p.call("GET", `/api/streams/${id}`, undefined, phone)).body.status).toBe("paused");
      await sweepStreams(p.app.log);
    }
    expect(p.count).toEqual({ active: 0, paused: 1 });
    expect(p.processes.has(id)).toBe(true);
    expect((await p.resume(id)).status).toBe(200);
  });
});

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

  it.each([[0, 14], [25, 0], [0, 2]])("keeps %i seconds before and %i after the broadcast (#306)", async (before, after) => {
    const { id } = (await p.open({ name: "Läktaren", deviceId: "phone-1" }, phone)).body;
    p.wait(before);
    await p.film(id, 60);
    await p.end(id);
    p.wait(after);
    const length = before + 60 + after;
    const rec = phoneRecording(START, [part(0, length)], {
      streamIds: [id], liveQuality: "high", events: [{ id: "l", type: "live", at: iso(0), streamId: id }],
    });
    expect((await send(rec)).body.need).toBe("all");
    upload(rec);
    await complete(rec);
    await recordings.idle();
    expect((await status(rec)).body.state).toBe("done");
    expect(real.vod(id).durationSeconds).toBe(length);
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
    // The broadcast has no picture of the second one: the phone must keep it (see "bad pieces")
    expect((await status(long)).body).toMatchObject({ state: "failed", error: expect.stringMatching(/^Reprisen är bytt, men 0:10 av matchen saknas/) as never });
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
    bad.add("30 10"); // only in the first part, which the broadcast has
    const long = phoneRecording(START, [part(0, 60), part(62, 28)], {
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

/** What is played, by where it comes from: ["p1001 x30", "pause1 x1", …]. */
function playing(id: string): string[] {
  const out: [string, number][] = [];
  for (const line of index(id).split("\n").filter((l) => l && !l.startsWith("#"))) {
    const from = line.split("_")[0] + (line.includes("_1f7c8a52_") ? "b" : "");
    if (out.at(-1)?.[0] === from) out.at(-1)![1]++;
    else out.push([from, 1]);
  }
  return out.map(([from, n]) => `${from} x${n}`);
}
const go = async (rec: Phone, scope = "all") => {
  await send(rec);
  upload(rec);
  await complete(rec, scope);
  await recordings.idle();
  return (await status(rec)).body;
};
const lostSegments = (id: string) => index(id).split("\n").filter((l) => l && !l.startsWith("#") && !real.files.has(`${id}/${l}`));
const live = (id: string) => [{ id: "l", type: "live", at: iso(0), streamId: id }];
const second = { recordingId: "1f7c8a52-3b1d-4c6e-9a70-5d2e8b4f1c33" };

describe("the network gone before a pause", () => {
  it("gives one pause, where it was pressed, with the number it had", async () => {
    const { id } = (await p.open({ name: "Läktaren", deviceId: "phone-1", team: "Hemmalaget", opponent: "Gästerna" }, phone)).body;
    await p.film(id, 60);
    p.wait(60);
    await p.pause(id, { type: "period", at: iso(120) });
    p.wait(60);
    await p.resume(id, { at: iso(180) });
    await p.film(id, 60);
    await p.end(id);
    const rec = phoneRecording(START, [part(0, 120, "pause"), part(180, 60)], {
      streamIds: [id], liveQuality: "low",
      events: [
        { id: "l", type: "live", at: iso(0), streamId: id }, { id: "p", type: "pause", at: iso(120), pauseType: "period" },
        { id: "r", type: "resume", at: iso(180) },
      ],
    });
    expect(await go(rec)).toMatchObject({ state: "done" });
    expect(playing(id)).toEqual(["p1001 x60", "pause1 x1", "p1002 x30"]);
    expect(real.vod(id).pauses).toMatchObject([{ n: 1, type: "period", at: iso(120), resumedAt: iso(180) }]);
    expect(real.vod(id).gaps).toBeUndefined();
  });
});

describe("a match filmed on after its highlights were made", () => {
  it("keeps the next recording in order, and touches only the one the phone has picture of", async () => {
    const a = await broadcast();
    const rec = recordingOf(a, { liveQuality: "low", events: [{ id: "l", type: "live", at: iso(0), streamId: a }, clip("press-0001", 30)] });
    expect((await go(rec, "clips")).state).toBe("waiting");
    expect(real.clips).toHaveLength(1);
    p.wait(60);
    const b = (await p.open({ name: "Läktaren", deviceId: "phone-1", team: "Hemmalaget", opponent: "Gästerna" }, phone)).body.id;
    for (let i = 0; i < 3; i++) {
      if (i > 0) {
        await p.pause(b);
        p.wait(20);
        await p.resume(b);
      }
      await p.film(b, 20);
    }
    await p.end(b);
    expect(real.vod(b).continues).toBe(a);
    const before = { index: index(b), vod: real.vod(b) };
    expect(playing(b)).toEqual(["p1 x10", "pause1 x1", "p2 x10", "pause2 x1", "p3 x10"]);
    await complete(rec);
    await recordings.idle();
    expect((await status(rec)).body.state).toBe("done");
    expect(playing(a)).toEqual(["p1001 x30"]);
    expect(index(b)).toBe(before.index);
    expect(real.vod(b)).toEqual(before.vod);
  });

  it("tells how little is missing between them, when the phone has filled some of it", async () => {
    const a = await broadcast();
    p.wait(60);
    const b = (await p.open({ name: "Läktaren", deviceId: "phone-1", team: "Hemmalaget", opponent: "Gästerna" }, phone)).body.id;
    await p.film(b, 60);
    await p.end(b);
    expect(real.vod(b).gaps).toMatchObject([{ before: "p1_seg_00000.ts", seconds: 60 }]);
    // It filmed 40 s longer than it could send
    const rec = phoneRecording(START, [part(0, 100)], { streamIds: [a], liveQuality: "low", events: [{ id: "l", type: "live", at: iso(0), streamId: a }] });
    expect(await go(rec)).toMatchObject({ state: "done" });
    expect(playing(b)).toEqual(["p1 x30"]);
    expect(real.vod(b).gaps).toHaveLength(1);
    expect(Math.abs(real.vod(b).gaps![0].seconds - 20)).toBeLessThanOrEqual(4);
  });
});

describe("the ids a phone sends", () => {
  const shared = () => [...real.files.keys()].filter((k) => /^(config|guest|clips)\//.test(k) && !/^config\/(recordings|delet|matches|teams)/.test(k)).sort();
  const others = () => {
    for (const k of ["config/pins.json", "guest/space1/x.mp4", "clips/ab12cd35/y.mp4", "ab12cd35/p1_seg_00000.ts"]) real.files.set(k, Buffer.from("x"));
  };
  const deletedWhileWorking = (id: string) => {
    (recordings["services"] as { repack?: unknown }).repack = async (...args: Parameters<typeof repackPiece>) => {
      if (repacked.length === 2) await p.call("DELETE", `/api/vod/${id}`);
      return fakeRepack(...args);
    };
  };

  it("never delete anything but the match that was deleted", async () => {
    const id = await broadcast();
    others();
    const before = shared();
    // Also one that looks right, but is nobody's deletion: it may be all there is of another match
    const rec = recordingOf(id, { liveQuality: "low", streamIds: [id, "config", "guest", "clips", "ab12cd35"] });
    await send(rec);
    upload(rec);
    deletedWhileWorking(id);
    p.wait(400); // no replay will come for the last one
    await complete(rec);
    await recordings.idle();
    expect((await status(rec)).body.state).toBe("deleted");
    expect(shared()).toEqual(before);
    expect(real.files.has("ab12cd35/p1_seg_00000.ts")).toBe(true);
    expect([...real.files.keys()].filter((k) => k.startsWith(`${id}/`) || k.startsWith("uploads/"))).toEqual([]);
  });

  it("nor do those of a record that is already stored", async () => {
    const id = await broadcast();
    others();
    const before = shared();
    const rec = recordingOf(id, { liveQuality: "low" });
    await send(rec);
    upload(rec);
    const list = JSON.parse(real.files.get("config/recordings.json")!.toString());
    list[0].streamIds = [id, "config", "guest", "clips", ""];
    list[0].streamId = "config";
    real.files.set("config/recordings.json", Buffer.from(JSON.stringify(list)));
    deletedWhileWorking(id);
    p.wait(400);
    await complete(rec);
    await recordings.idle();
    await p.call("DELETE", `/api/vod/${id}`);
    await recordings.idle();
    expect(shared()).toEqual(before);
  });
});

describe("a stream that is in memory but not in the index", () => {
  it("is not a deleted one: its files are kept and it gets its replay", async () => {
    vi.spyOn(real, "addVodEntry").mockRejectedValueOnce(new Error("storage is away"));
    const id = await broadcast();
    expect(real.vods).toEqual([]);
    const files = [...real.files.keys()].filter((k) => k.startsWith(`${id}/`));
    expect(files.length).toBeGreaterThan(30);
    expect(await go(recordingOf(id, { liveQuality: "low" }))).toMatchObject({ state: "done" });
    for (const k of files) expect(real.files.has(k), k).toBe(true);
    expect(playing(id)).toEqual(["p1001 x30"]);
    expect(real.vod(id).localRecording).toBeDefined();
  });
});

describe("two phones' recordings of one match", () => {
  it.each([["at once", 0], ["when the old replay has been cleaned away", 8 * DAY]])("the one held up does not undo the other's, tried again %s", async (_when, later) => {
    const id = await broadcast();
    const A = recordingOf(id, { liveQuality: "low" });
    const B = phoneRecording(START, [part(0, 20)], { streamIds: [id], liveQuality: "low", events: live(id), ...second });
    // B has its plan, and is cut off before the swap
    await send(B);
    upload(B);
    real.failing = (what, key) => { if (what === "write" && key === `${id}/index.m3u8`) throw new Error("storage is away"); };
    await complete(B);
    await recordings.idle();
    real.failing = null;
    expect(real.files.has(`uploads/${second.recordingId}/state/plan.json`)).toBe(true);
    expect(await go(A)).toMatchObject({ state: "done" });
    expect(playing(id)).toEqual(["p1001 x30"]);
    p.wait(later);
    await recordings.sweep();
    await recordings.resume();
    await recordings.idle();
    expect((await status(B)).body.state).toBe("done");
    // B's twenty seconds, and the rest still A's
    expect(playing(id)).toEqual(["p1001b x10", "p1001 x20"]);
    expect(lostSegments(id)).toEqual([]);
    // And when all of it is cleaned, what is played is still there and nothing else is
    p.wait(8 * DAY);
    await recordings.sweep();
    p.wait(8 * DAY);
    await recordings.sweep();
    expect(lostSegments(id)).toEqual([]);
    expect([...real.files.keys()].filter((k) => k.startsWith(`${id}/p1_seg`))).toEqual([]);
  });
});

describe("bad pieces", () => {
  const long = (id: string) => phoneRecording(START, [part(0, 600)], { streamIds: [id], liveQuality: "low", events: live(id) });

  it("are never answered `done` while nobody else has the picture, but the better replay is shown", async () => {
    const id = await broadcast();
    for (const s of [300, 310, 320, 330, 340]) bad.add(`${s} 10`);
    const rec = long(id);
    expect(await go(rec)).toMatchObject({ state: "failed", missing: [], error: "Reprisen är bytt, men 0:50 av matchen saknas i den: de delarna av inspelningen gick inte att läsa." });
    expect(playing(id)).toEqual(["p1001 x275"]);
    expect(real.vod(id).gaps).toMatchObject([{ seconds: 50 }]);
    expect((await p.call("GET", "/api/admin/recordings")).body[0]).toMatchObject({ state: "failed", swapped: true });
    // Asked again when the trouble is over: only those are done again, and now it is whole
    const before = repacked.length;
    bad.clear();
    await complete(rec);
    await recordings.idle();
    expect((await status(rec)).body).toMatchObject({ state: "done", error: null });
    expect(repacked.length - before).toBe(5);
    expect(playing(id)).toEqual(["p1001 x300"]);
    expect(real.vod(id)).toMatchObject({ durationSeconds: 600 });
    expect(real.vod(id).gaps).toBeUndefined();
    // The broadcast's, exchanged the first time, is cleaned away like after any swap
    p.wait(8 * DAY);
    await recordings.sweep();
    expect([...real.files.keys()].filter((k) => /\/p1_seg|\/index\.before/.test(k) || k.startsWith("uploads/"))).toEqual([]);
    expect(lostSegments(id)).toEqual([]);
  });

  it("do not make it `done` the next time either, if they are still bad", async () => {
    const id = await broadcast();
    bad.add("300 10");
    const rec = long(id);
    await go(rec);
    await complete(rec);
    await recordings.idle();
    expect((await status(rec)).body.state).toBe("failed");
    // After 30 days it is given up here: the old replay goes, the one that is shown stays
    p.wait(31 * DAY);
    await recordings.sweep();
    expect(lostSegments(id)).toEqual([]);
    expect([...real.files.keys()].filter((k) => k.includes("/p1_seg") || k.startsWith("uploads/"))).toEqual([]);
  });

  it("are tried again also when the whole was refused for them", async () => {
    const id = await broadcast();
    for (const d of ["0 10", "10 10", "20 10"]) bad.add(d);
    const rec = recordingOf(id, { liveQuality: "low" });
    expect((await go(rec)).state).toBe("failed");
    const before = repacked.length;
    bad.clear();
    await complete(rec);
    await recordings.idle();
    expect((await status(rec)).body).toMatchObject({ state: "done", error: null });
    expect(repacked.length - before).toBe(3);
    expect(playing(id)).toEqual(["p1001 x30"]);
  });

  it("do not keep a match that was never broadcast from being shown", async () => {
    for (const s of [0, 10, 20]) bad.add(`${s} 10`);
    const rec = phoneRecording(START, [part(0, 100)], { mode: "local", liveQuality: null });
    p.wait(200);
    const answer = await go(rec);
    expect(answer).toMatchObject({ state: "failed", error: expect.stringMatching(/0:30 av matchen saknas/) as never });
    expect((await p.call("GET", "/api/vod")).body).toMatchObject([{ id: answer.streamId, durationSeconds: 70 }]);
  });
});

describe("a server in trouble", () => {
  it("only puts the work off: no room, and nothing is taken for broken", async () => {
    const id = await broadcast();
    const rec = recordingOf(id, { liveQuality: "low" });
    (recordings["services"] as { repack?: unknown }).repack = async () => { throw new Error("för lite plats på servern"); };
    expect((await go(rec)).state).toBe("processing");
    useFakes();
    await recordings.resume();
    await recordings.idle();
    expect((await status(rec)).body.state).toBe("done");
  });

  it("does not skip a highlight because ffmpeg was killed", async () => {
    const id = await broadcast();
    const { convertSegmentsToMp4 } = await import("../mp4-converter.js");
    vi.mocked(convertSegmentsToMp4).mockRejectedValueOnce(Object.assign(new Error("Command failed"), { cmd: "ffmpeg", stderr: "", killed: false, signal: "SIGKILL" }));
    const rec = recordingOf(id, { liveQuality: "low", events: [clip("press-0001", 30)] });
    expect((await go(rec)).state).toBe("processing");
    expect(real.clips).toEqual([]);
    await recordings.resume();
    await recordings.idle();
    expect((await status(rec)).body.state).toBe("done");
    expect(real.clips).toHaveLength(1);
    // And all of it at the lowest priority
    expect(vi.mocked(convertSegmentsToMp4).mock.lastCall![1]).toEqual({ background: true });
  });

  it("failing while the highlights are made early does not make the recording a failed one", async () => {
    const id = await broadcast();
    const rec = recordingOf(id, { liveQuality: "low", events: [clip("press-0001", 30)] });
    (recordings["services"] as { repack?: unknown }).repack = async () => { throw new Error("no"); };
    await go(rec, "clips");
    for (let i = 0; i < 12; i++) {
      recordings["enqueue"](rec.manifest.recordingId);
      await recordings.idle();
    }
    expect((await status(rec)).body).toMatchObject({ state: "waiting", error: null });
    useFakes();
    await complete(rec);
    await recordings.idle();
    expect((await status(rec)).body.state).toBe("done");
  });

  it("is why the broadcast's word is not enough: the phone's is needed when a segment is not there", async () => {
    const id = await broadcast();
    real.files.delete(`${id}/p1_seg_00010.ts`);
    expect((await send(recordingOf(id))).body).toMatchObject({ state: "waiting", need: "all" });
  });
});

describe("one piece that the server seems to be in trouble with", () => {
  const trouble = new Error("servern hade inte plats eller minne: Cannot allocate memory");
  const again = async (rec: Phone, times: number) => {
    for (let i = 0; i < times; i++) {
      recordings["enqueue"](rec.manifest.recordingId);
      await recordings.idle();
    }
  };

  it("does not hold up the match: it is the piece, when the others go through", async () => {
    let well = false;
    (recordings["services"] as { repack?: unknown }).repack = async (...args: Parameters<typeof repackPiece>) => {
      if (!well && readFileSync(args[1], "utf8").trim() === "300 10") throw trouble;
      return fakeRepack(...args);
    };
    const rec = phoneRecording(START, [part(0, 600)], { mode: "local", liveQuality: null });
    p.wait(700);
    // Not on the first try: it may have been the server after all
    expect((await go(rec)).state).toBe("processing");
    await again(rec, 1);
    expect((await status(rec)).body.state).toBe("processing");
    await again(rec, 1);
    expect((await status(rec)).body).toMatchObject({ state: "failed", error: expect.stringMatching(/^Reprisen är bytt, men 0:10/) as never });
    expect((await p.call("GET", "/api/vod")).body).toMatchObject([{ durationSeconds: 590 }]);
    well = true;
    await complete(rec);
    await recordings.idle();
    expect((await status(rec)).body.state).toBe("done");
    expect(real.vods[0].durationSeconds).toBe(600);
  });

  it("is not blamed while the server can do no other piece either", async () => {
    const id = await broadcast();
    let well = true;
    (recordings["services"] as { repack?: unknown }).repack = async (...args: Parameters<typeof repackPiece>) => {
      if (repacked.length === 2) well = false;
      if (!well) throw trouble;
      return fakeRepack(...args);
    };
    const rec = recordingOf(id, { liveQuality: "low" });
    await go(rec);
    await again(rec, 5);
    expect((await status(rec)).body.state).toBe("processing");
    expect(real.files.get(`uploads/${rec.manifest.recordingId}/state/work.json`)?.toString() ?? "").not.toContain('"bad"');
    useFakes();
    await again(rec, 1);
    expect((await status(rec)).body.state).toBe("done");
  });
});

describe("storage away for longer than it is tried", () => {
  async function stopped(): Promise<{ id: string; rec: Phone }> {
    const id = await broadcast();
    const rec = recordingOf(id, { liveQuality: "low" });
    await send(rec);
    upload(rec);
    const timers = vi.spyOn(recordings as unknown as { later: () => void }, "later").mockImplementation(() => {});
    const starting = complete(rec);
    (recordings["services"] as { repack?: unknown }).repack = async () => {
      real.failing = () => { throw new Error("storage is away"); };
      throw new Error("storage is away");
    };
    await starting;
    await recordings.idle();
    for (let i = 0; i < 12; i++) {
      recordings["enqueue"](rec.manifest.recordingId);
      await recordings.idle();
    }
    timers.mockRestore();
    real.failing = null;
    useFakes();
    expect((await status(rec)).body.state).toBe("processing");
    return { id, rec };
  }

  it.each([
    ["the hourly cleaning", () => recordings.sweep()],
    ["the phone asking again", (rec: Phone) => complete(rec)],
  ])("is gone on with by %s", async (_what, wake) => {
    const { id, rec } = await stopped();
    await wake(rec);
    await recordings.idle();
    expect((await status(rec)).body.state).toBe("done");
    expect(playing(id)).toEqual(["p1001 x30"]);
  });

  it("but one that waits for its turn or its time is left alone", async () => {
    const id = await broadcast();
    const rec = recordingOf(id, { liveQuality: "low" });
    (recordings["services"] as { repack?: unknown }).repack = async () => { throw new Error("no"); };
    expect((await go(rec)).state).toBe("processing");
    expect(recordings["timers"].size).toBe(1);
    await recordings.sweep();
    expect(recordings["running"]).toBeNull();
  });
});

describe("a broadcast whose replay was never put together", () => {
  async function unstitched(film: (id: string) => Promise<void>, broken: RegExp): Promise<string> {
    const { id } = (await p.open({ name: "Läktaren", deviceId: "phone-1", team: "Hemmalaget", opponent: "Gästerna" }, phone)).body;
    await film(id);
    real.failing = (what, key) => { if (what === "write" && broken.test(key)) throw new Error("storage is away"); };
    await p.end(id);
    real.failing = null;
    p.wait(600);
    return id;
  }
  const late = (id: string, more: object = {}) => phoneRecording(START, [part(40, 20)], { streamIds: [id], liveQuality: "low", events: live(id), ...more });

  it.each([["", /\/index\.m3u8$/], [", nor the list of its last part", /\.m3u8$/]])("keeps what only it has picture of%s", async (_how, broken) => {
    const id = await unstitched((x) => p.film(x, 60), broken);
    expect(real.files.has(`${id}/index.m3u8`)).toBe(false);
    expect(await go(late(id))).toMatchObject({ state: "done" });
    expect(playing(id)).toEqual(["p1 x20", "p1001 x10"]);
    expect(lostSegments(id)).toEqual([]);
    expect(real.vod(id).durationSeconds).toBe(60);
  });

  it("keeps its parts in order, with the pause between and a restart of the feed, also segments never noted", async () => {
    const id = await unstitched(async (x) => {
      await p.film(x, 20);
      await p.film(x, 10, { restart: true });
      await p.pause(x);
      await p.resume(x);
      await p.film(x, 10);
    }, /\/index\.m3u8$/);
    const timeline = JSON.parse(real.files.get(`${id}/p2.timeline.json`)!.toString()) as unknown[];
    real.files.set(`${id}/p2.timeline.json`, Buffer.from(JSON.stringify(timeline.slice(0, -1))));
    // Already when it is asked whether the phone's recording is needed
    await send(late(id, { liveQuality: "high" }));
    const lines = index(id).split("\n");
    expect(playing(id)).toEqual(["p1 x15", "pause1 x1", "p2 x5"]);
    expect(lines.filter((l) => l === "#EXT-X-DISCONTINUITY")).toHaveLength(3);
    const names = lines.filter((l) => l && !l.startsWith("#"));
    expect(names.slice(0, 15).map((n) => n.includes("_r1_"))).toEqual([...Array(10).fill(false), ...Array(5).fill(true)]);
  });

  it("gets a part back that the replay lacks", async () => {
    const { id } = (await p.open({ name: "Läktaren", deviceId: "phone-1", team: "Hemmalaget", opponent: "Gästerna" }, phone)).body;
    await p.film(id, 60);
    await p.pause(id);
    await p.resume(id);
    await p.film(id, 20);
    // The stitching skips a list it cannot read
    const read = real.readFile;
    real.readFile = async (key) => (key === `${id}/p1.m3u8` ? null : read(key));
    await p.end(id);
    real.readFile = read;
    expect(playing(id)).toEqual(["pause1 x1", "p2 x10"]);
    expect(await go(phoneRecording(START, [part(60, 20)], { streamIds: [id], liveQuality: "low", events: live(id) }))).toMatchObject({ state: "done" });
    expect(playing(id)[0]).toBe("p1 x30");
    expect(lostSegments(id)).toEqual([]);
  });

  it("is not put together for a match that is deleted just then", async () => {
    const id = await unstitched((x) => p.film(x, 60), /\/index\.m3u8$/);
    const list = real.listSizes;
    real.listSizes = async (prefix) => {
      const sizes = await list(prefix);
      if (prefix === `${id}/p`) {
        real.listSizes = list;
        await p.call("DELETE", `/api/vod/${id}`);
      }
      return sizes;
    };
    await send(late(id, { liveQuality: "high" }));
    expect(real.vods).toEqual([]);
    expect([...real.files.keys()].filter((k) => k.startsWith(`${id}/`))).toEqual([]);
  });
});

describe("a replay that is swapped although what comes after it fails", () => {
  it("is told as swapped, and the old one is cleaned away", async () => {
    const id = await broadcast();
    const rec = recordingOf(id, { liveQuality: "low", events: [...live(id), clip("press-0001", 30)] });
    const { convertSegmentsToMp4 } = await import("../mp4-converter.js");
    const works = vi.mocked(convertSegmentsToMp4).getMockImplementation()!;
    vi.mocked(convertSegmentsToMp4).mockImplementation(async () => { throw Object.assign(new Error("Command failed"), { killed: true, signal: "SIGTERM" }); });
    try {
      await go(rec);
      for (let i = 0; i < 10; i++) {
        recordings["enqueue"](rec.manifest.recordingId);
        await recordings.idle();
      }
    } finally {
      vi.mocked(convertSegmentsToMp4).mockImplementation(works);
    }
    expect((await status(rec)).body).toMatchObject({ state: "failed" });
    expect((await p.call("GET", "/api/admin/recordings")).body[0]).toMatchObject({ state: "failed", swapped: true });
    expect(playing(id)).toEqual(["p1001 x30"]);
    p.wait(31 * DAY);
    await recordings.sweep();
    expect([...real.files.keys()].filter((k) => k.includes("/p1_seg") || k.includes("index.before") || k.startsWith("uploads/"))).toEqual([]);
    expect(lostSegments(id)).toEqual([]);
  });
});

describe("a stop that could not be noted (#292)", () => {
  const finalize = async (id: string) => {
    // What finalizeOrphanedVods does an hour later (streams.ts)
    await real.updateVodEntry(id, { stoppedAt: real.vod(id).createdAt });
    const { finishRecording } = await import("../films.js");
    await finishRecording(id, console as never);
  };

  it.each([["", false], [", also when the index cannot be read just then", true]])("does not bring the broadcast's replay back over the phone's%s", async (_how, away) => {
    const { id } = (await p.open({ name: "Läktaren", deviceId: "phone-1" }, phone)).body;
    await p.film(id, 60);
    const update = real.updateVodEntry;
    real.updateVodEntry = async (which, change) => {
      if (change.stoppedAt) throw new Error("storage is away");
      return update(which, change);
    };
    await p.end(id);
    real.updateVodEntry = update;
    expect(playing(id)).toEqual(["p1 x30"]);
    expect((await go(recordingOf(id, { liveQuality: "low" }))).state).toBe("done");
    await real.updateVodEntry(id, { stoppedAt: real.vod(id).createdAt });
    if (away) vi.spyOn(real, "readVodIndex").mockRejectedValueOnce(new Error("storage is away"));
    const { finishRecording } = await import("../films.js");
    await finishRecording(id, console as never);
    expect(playing(id)).toEqual(["p1001 x30"]);
    await finalize(id);
    expect(playing(id)).toEqual(["p1001 x30"]);
  });
});

describe("deleted just as its manifest arrives", () => {
  it("stays deleted, with nothing about the match left", async () => {
    const id = await broadcast();
    const rec = recordingOf(id, { liveQuality: "low" });
    await send(rec);
    const read = real.readVodIndex;
    real.readVodIndex = async () => {
      const index = await read();
      real.readVodIndex = read;
      await p.call("DELETE", `/api/vod/${id}`);
      return index;
    };
    expect((await send(rec)).body).toMatchObject({ state: "deleted", need: "none" });
    expect((await status(rec)).body.state).toBe("deleted");
    expect((await p.call("GET", "/api/admin/recordings")).body).toEqual([]);
    expect([...real.files.keys()].filter((k) => k.startsWith("uploads/"))).toEqual([]);
    expect(real.files.get("config/recordings.json")!.toString()).not.toContain("Läktaren");
  });
});

describe("while a match is being broadcast", () => {
  it("rests between the pieces, three times as long as each took, and works on when it is over", async () => {
    const id = await broadcast();
    const rests: number[] = [];
    let busy = true;
    Object.assign(recordings["services"], {
      busy: () => busy,
      rest: async (ms: number) => { rests.push(ms); if (rests.length === 4) busy = false; },
      repack: async (...args: Parameters<typeof repackPiece>) => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        return fakeRepack(...args);
      },
    });
    expect((await go(recordingOf(id, { liveQuality: "low" }))).state).toBe("done");
    expect(rests).toHaveLength(4);
    expect(Math.min(...rests)).toBeGreaterThan(25);
    expect(Math.max(...rests)).toBeLessThanOrEqual(20_000);
  });

  it("is told by the streams that are on", async () => {
    const services = recordings["services"];
    const { id } = (await p.open({ name: "Läktaren", deviceId: "phone-1" }, phone)).body;
    expect(services.busy!()).toBe(true);
    await p.end(id);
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

  describe("that the admin has removed from the schedule", () => {
    const remove = (matchId: string) => p.call("DELETE", `/api/admin/matches/${matchId}`);

    it.each([["before the manifest came", 0], ["before the upload", 1], ["while it was being made", 2]])("does not come back, removed %s", async (_when, step) => {
      const matchId = await p.match();
      p.wait(300);
      const rec = local({ matchId });
      if (step === 0) expect((await remove(matchId)).status).toBe(204);
      await send(rec);
      if (step === 1) expect((await remove(matchId)).status).toBe(204);
      if (step < 2) expect((await status(rec)).body.state).toBe("deleted");
      upload(rec);
      if (step === 2) {
        (recordings["services"] as { repack?: unknown }).repack = async (...args: Parameters<typeof repackPiece>) => {
          if (repacked.length === 2) expect((await remove(matchId)).status).toBe(204);
          return fakeRepack(...args);
        };
      }
      await complete(rec);
      await recordings.idle();
      expect((await status(rec)).body.state).toBe("deleted");
      expect(real.vods).toEqual([]);
      expect(real.clips).toEqual([]);
      expect((await p.call("GET", "/api/matches")).body).toEqual([]);
      await recordings.sweep();
      expect([...real.files.keys()].filter((k) => k.startsWith("uploads/") || /^[0-9a-f]{8}\//.test(k))).toEqual([]);
    });

    it("keeps its recording when it could not be removed after all", async () => {
      const matchId = await p.match();
      p.wait(300);
      const rec = local({ matchId });
      real.failing = (what, key) => { if (what === "write" && key === "config/matches.json") throw new Error("storage is away"); };
      expect((await remove(matchId)).status).toBe(500);
      real.failing = null;
      expect((await make(rec)).state).toBe("done");
      // And then it has a recording, which is what is deleted
      expect((await remove(matchId)).status).toBe(409);
    });

    it("says nothing about one that was broadcast", async () => {
      const matchId = await p.match();
      const id = await broadcast();
      real.vods = real.vods.map(({ matchId: _, ...v }) => v);
      (await import("../state.js")).streamMeta.clear();
      expect((await remove(matchId)).status).toBe(204);
      expect(await go(recordingOf(id, { liveQuality: "low", matchId }))).toMatchObject({ state: "done" });
    });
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

describe("a team that becomes private (SportAlong)", () => {
  it("makes nothing of what was already sent, and keeps none of it", async () => {
    const id = await broadcast();
    const rec = recordingOf(id, { liveQuality: "low" });
    expect((await send(rec)).body.need).toBe("all");
    upload(rec);
    const team = (await teams.ensure("Hemmalaget", { own: true }))!;
    // Between the last look and the work itself
    const { services } = recordings as unknown as { services: { isPrivate: (of: unknown) => Promise<boolean> } };
    const { isPrivate } = services;
    let looks = 0;
    services.isPrivate = async (of) => (looks++ > 0 ? isPrivate(of) : false);
    await teams.setViewerAccess(team.id, "closed");
    await complete(rec);
    await recordings.idle();
    expect((await status(rec)).body).toMatchObject({ state: "failed" });
    expect([...real.files.keys()].filter((k) => /^uploads\/.*\/p\d/.test(k))).toEqual([]);
    // The phone is never told that it may delete its film
    expect(await send(rec)).toMatchObject({ status: 409, body: { error: "live_only" } });
  });
});
