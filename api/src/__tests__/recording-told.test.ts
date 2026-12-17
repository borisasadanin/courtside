/**
 * What the photographer says of a match when its recording is already sent:
 * which match it was, and the result (#262, #298). The pictures are the same;
 * the replay, its highlights and the opponent's space follow.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { ADMIN, Platform } from "./film-fakes.js";
import { camera, phoneRecording, recordingStorage, type FakeStorage, type PhonePart } from "./recording-fakes.js";
import { guestSpaces, matches, recordings } from "../state.js";
import type { repackPiece } from "../recording-repack.js";
import { KEEP_AFTER_SWAP_MS } from "../recordings.js";
import type { Film } from "../films.js";
import type { Match } from "../matches.js";

vi.mock("../mp4-converter.js", () => ({
  convertSegmentsToMp4: vi.fn(async (s: { key: string }[]) => Buffer.from(`mp4 ${s.map((x) => x.key).join()}`)),
  extractThumbnail: vi.fn(async () => Buffer.from("jpg")),
  extractSegmentFrame: vi.fn(async () => Buffer.from("jpg")),
}));

const START = Date.parse("2026-12-12T12:00:00.000Z");
const iso = (s: number) => new Date(START + s * 1000).toISOString();
const ID = "0f7c8a52-3b1d-4c6e-9a70-5d2e8b4f1c33";
let p: Platform;
let real: FakeStorage;
let phone: { "x-device-token": string };
let midway: (() => Promise<unknown>) | null;

const fakeRepack: typeof repackPiece = async (_init, path) => {
  const [start, duration] = readFileSync(path, "utf8").trim().split(" ").map(Number);
  await midway?.();
  midway = null;
  return Array.from({ length: duration / 2 }, (_, i) => ({ data: Buffer.from(`phone ${start + i * 2}`), start: start + i * 2, duration: 2, frames: 60, sound: 2 }));
};

async function begin(): Promise<void> {
  p = new Platform();
  real = recordingStorage();
  p.storage = real as never;
  await p.start(iso(0));
  for (const how of ["log", "info", "warn", "error"] as const) vi.spyOn(console, how).mockImplementation(() => {});
  phone = camera(real, "cam-1");
  midway = null;
  (recordings["services"] as { repack?: unknown }).repack = fakeRepack;
}
async function end(): Promise<void> {
  real.failing = null;
  await recordings.idle();
  await p.stop();
  vi.restoreAllMocks();
}
beforeEach(begin);
afterEach(end);

const part = (from: number, seconds: number): PhonePart => ({
  from, seconds, ended: "stop",
  data: { init: Buffer.from("header"), pieces: Array.from({ length: seconds / 10 }, (_, i) => ({ start: i * 10, duration: 10, data: Buffer.from(`${i * 10} 10`) })) },
});
const presses = [
  { id: "press-0001", type: "clip", at: iso(30), team: "own" },
  { id: "press-0002", type: "clip", at: iso(40), team: "opponent" },
];
const score = (home: number, away: number, at: number) => ({ id: `r${at}`, type: "result", at: iso(at), home, away });
const recording = (more: object = {}) => phoneRecording(START, [part(0, 60)], { mode: "local", liveQuality: null, events: presses, ...more });
type Phone = ReturnType<typeof recording>;

const send = (rec: Phone, more: object = {}) => p.call("POST", "/api/recordings", { ...rec.manifest, sentAt: p.iso(), ...more }, phone);
const ask = () => p.call("GET", `/api/recordings/${ID}`, undefined, phone);
async function make(rec: Phone): Promise<string> {
  expect((await send(rec)).body).toMatchObject({ manifestAccepted: true });
  for (const [name, data] of rec.files) real.files.set(`uploads/${ID}/${name}`, data);
  await p.call("POST", `/api/recordings/${ID}/complete`, { scope: "all" }, phone);
  await recordings.idle();
  const { body } = await ask();
  expect(body.state).toBe("done");
  expect(body).not.toHaveProperty("manifestAccepted");
  return body.streamId;
}
const films = async () => (await p.call("GET", "/api/vod")).body as Film[];
const schedule = async () => (await p.call("GET", "/api/matches")).body as Match[];
const record = () => (JSON.parse(real.files.get("config/recordings.json")!.toString()) as Record<string, unknown>[])[0];
const scheduled = async (opponentName: string, more: object = {}) =>
  (await matches.create({ date: "2026-12-12", ownTeamName: "Hemmalaget", opponentName, venue: "Sporthallen", ...more })).id;

describe("which match it was, said when the replay is there", () => {
  it("moves the replay, its highlights, the MVP and the opponent's space, and takes away the match made for it", async () => {
    const right = await scheduled("Bortalaget", { date: "2026-12-13" });
    const rec = recording({ events: [...presses, score(50, 49, 60)] });
    p.wait(100);
    const replay = await make(rec);
    const made = (await films())[0].matchId!;
    expect(made).not.toBe(right);
    const mvp = { clipId: real.clips[0].id, jersey: "12" };
    await matches.setMvp(made, mvp);
    const [old] = await guestSpaces.list();
    const oldFiles = () => [...real.files.keys()].filter((k) => k.startsWith(`guest/${old.id}/`));
    expect(oldFiles()).toHaveLength(2);

    p.wait(60);
    const answer = await send(rec, { matchId: right });
    expect(answer.body).toMatchObject({ state: "done", manifestAccepted: true, streamId: replay });

    const [film, ...more] = await films();
    expect(more).toEqual([]);
    expect(film).toMatchObject({
      id: replay, matchId: right, homeTeam: "Hemmalaget", awayTeam: "Bortalaget", matchTitle: "Hemmalaget vs Bortalaget",
      matchDate: "2026-12-13", location: "Sporthallen", result: { home: 50, away: 49 },
    });
    const list = await schedule();
    expect(list.map((m) => m.id)).toEqual([right]);
    expect(list[0]).toMatchObject({ status: "ended", recordingIds: [replay], result: { home: 50, away: 49 }, mvp });

    // The wrong opponent may have been given the code
    const [space, ...others] = await guestSpaces.list();
    expect(others).toEqual([]);
    expect(space).toMatchObject({
      matchId: right, awayTeam: "Bortalaget", venue: "Sporthallen", matchDate: "2026-12-13", endedAt: old.endedAt, result: { home: 50, away: 49 },
      clips: [{ id: old.clips[0].id, clientId: "press-0002" }],
    });
    expect(space.code).not.toBe(old.code);
    expect(space).not.toHaveProperty("moved");
    expect(oldFiles()).toEqual([]);
    expect([...real.files.keys()].filter((k) => k.startsWith("guest/")).sort()).toEqual(["jpg", "mp4"].map((e) => `guest/${space.id}/${old.clips[0].id}.${e}`));
    expect((await p.call("GET", "/api/admin/recordings")).body[0]).toMatchObject({ matchId: right, awayTeam: "Bortalaget", matchDate: "2026-12-13" });
  });

  it("is also said by the teams' names, and weeks later when the files are cleaned away", async () => {
    const rec = recording();
    const replay = await make(rec);
    p.wait(KEEP_AFTER_SWAP_MS / 1000 + 3600);
    await recordings.sweep();
    expect(real.files.has(`uploads/${ID}/state/manifest.json`)).toBe(false);
    expect((await send(rec, { opponent: "Bortalaget" })).body).toMatchObject({ state: "done", manifestAccepted: true });
    expect((await films()).map((f) => [f.id, f.awayTeam])).toEqual([[replay, "Bortalaget"]]);
    expect((await schedule()).map((m) => m.opponent.name)).toEqual(["Bortalaget"]);
    // Nothing is left behind where nobody cleans again
    expect([...real.files.keys()].filter((k) => k.startsWith("uploads/"))).toEqual([]);
  });

  it("keeps the space and its code for another match against the same opponent", async () => {
    const right = await scheduled("Gästerna", { date: "2026-12-13" });
    await make(recording());
    const [{ id, code }] = await guestSpaces.list();
    await send(recording(), { matchId: right });
    expect(await guestSpaces.list()).toMatchObject([{ id, code, matchId: right, matchDate: "2026-12-13" }]);
  });

  it("puts the clips in the space the match has already, and leaves the matches the admin entered", async () => {
    const wrong = await scheduled("Gästerna");
    const right = await scheduled("Bortalaget");
    const other = camera(real, "cam-2");
    const live = (await p.open({ name: "Sidan", deviceId: "phone-2", matchId: right }, other)).body.id;
    await p.film(live, 30);
    await p.call("POST", `/api/streams/${live}/clip`, { clientId: "press-0009", timestamp: p.iso(-5000), team: "opponent" }, other);
    await p.film(live, 10);
    await p.end(live);
    const [there] = await guestSpaces.list();
    await make(recording());
    expect(await guestSpaces.list()).toHaveLength(2);

    await send(recording(), { matchId: right });
    const [space, ...rest] = await guestSpaces.list();
    expect(rest).toEqual([]);
    expect(space).toMatchObject({ id: there.id, code: there.code });
    expect(space.clips.map((c) => c.clientId).sort()).toEqual(["press-0002", "press-0009"]);
    for (const c of space.clips) expect(real.files.has(`guest/${space.id}/${c.id}.mp4`)).toBe(true);
    expect((await schedule()).map((m) => [m.id, m.status]).sort()).toEqual([[wrong, "planned"], [right, "ended"]].sort());
  });

  it("takes it out of a film it was not part of, and into the one it was", async () => {
    const [wrong, right] = [await scheduled("Gästerna"), await scheduled("Bortalaget")];
    const broadcast = async (matchId: string) => {
      const { id } = (await p.open({ name: "Läktaren", deviceId: "phone-1", matchId }, phone)).body;
      await p.film(id, 30);
      await p.end(id);
      return id as string;
    };
    p.wait(100);
    const a = await broadcast(wrong);
    const b = await broadcast(right);
    const replay = await make(recording({ matchId: wrong }));
    expect((await films()).map((f) => f.recordingIds).sort()).toEqual([[replay, a], [b]].sort());
    await send(recording(), { matchId: right });
    expect((await films()).map((f) => f.recordingIds).sort()).toEqual([[a], [replay, b]].sort());
    for (const v of real.vods) expect(v.continues).toBe(v.id === b ? replay : undefined);
  });

  it("is not undone by the same manifest again, after the admin has changed the match", async () => {
    const rec = recording({ events: [...presses, score(50, 49, 60)] });
    const replay = await make(rec);
    const made = (await films())[0].matchId!;
    await p.call("PUT", `/api/admin/matches/${made}`, { date: "2026-12-11", opponentName: "Bortalaget" });
    await p.call("DELETE", `/api/vod/${replay}/result`, undefined, ADMIN);
    expect((await send(rec)).body.manifestAccepted).toBe(true);
    expect((await films())[0]).toMatchObject({ matchId: made, matchDate: "2026-12-11", awayTeam: "Bortalaget" });
    expect((await films())[0].result).toBeUndefined();
  });

  it("is finished when the phone asks again, wherever storage failed", async () => {
    const run = async (failAt: number) => {
      const right = await scheduled("Bortalaget");
      const rec = recording({ events: [...presses, score(50, 49, 60)] });
      const replay = await make(rec);
      await matches.setMvp((await films())[0].matchId!, { clipId: real.clips[0].id, jersey: "12" });
      let writes = 0;
      // Also between an index and the next: every change of one is a step of its own
      const failing = { ...real };
      const step = () => { if (++writes === failAt) throw new Error("storage is away"); };
      for (const name of ["uploadBuffer", "updateVodEntry", "deletePrefix"] as const) {
        (real as unknown as Record<string, unknown>)[name] = async (...args: unknown[]) => { step(); return (failing[name] as (...a: unknown[]) => unknown)(...args); };
      }
      const late = { matchId: right, events: [...presses, score(61, 58, 90)] };
      p.wait(200);
      const first = await send(rec, late);
      Object.assign(real, { uploadBuffer: failing.uploadBuffer, updateVodEntry: failing.updateVodEntry, deletePrefix: failing.deletePrefix });
      if (first.status !== 200) expect(await send(rec, late)).toMatchObject({ status: 200, body: { manifestAccepted: true } });
      const [space, ...rest] = await guestSpaces.list();
      expect(rest).toEqual([]);
      expect(space).toMatchObject({ matchId: right, result: { home: 61, away: 58 }, clips: [{ clientId: "press-0002" }] });
      expect(space).not.toHaveProperty("moved");
      expect([...real.files.keys()].filter((k) => k.startsWith("guest/")).every((k) => k.startsWith(`guest/${space.id}/`))).toBe(true);
      expect(await films()).toMatchObject([{ id: replay, matchId: right, result: { home: 61, away: 58 } }]);
      expect(await schedule()).toMatchObject([{ id: right, mvp: { jersey: "12" } }]);
      return first.status === 200;
    };
    let steps = 0;
    for (let k = 1; !(await run(k)); k++) {
      steps = k;
      await end();
      await begin();
    }
    expect(steps).toBeGreaterThan(8);
  }, 30_000);
});

describe("said while the replay is being made", () => {
  it("is what it is made for, also said at the very end", async () => {
    const right = await scheduled("Bortalaget");
    await p.call("PUT", "/api/broadcast/recording-only", { on: true, team: "Hemmalaget", opponent: "Gästerna" }, phone);
    const rec = recording();
    midway = async () => expect((await send(rec, { matchId: right, events: [...presses, score(61, 58, 70)] })).body).toMatchObject({ state: "processing", manifestAccepted: true });
    p.wait(100);
    const replay = await make(rec);
    expect(await films()).toMatchObject([{ id: replay, matchId: right, result: { home: 61, away: 58 } }]);
    // The match that was made when the filming began is not waited for any more
    expect((await schedule()).map((m) => m.id)).toEqual([right]);
    expect((await guestSpaces.list()).map((s) => s.matchId)).toEqual([right]);
  });

  it("is followed although it came after the swap", async () => {
    const right = await scheduled("Bortalaget");
    const rec = recording();
    const write = real.uploadBuffer;
    real.uploadBuffer = async (key, body) => {
      await write(key, body);
      // A highlight's file: the replay is on its first match by then
      if (key.startsWith("clips/") && key.endsWith(".mp4")) {
        real.uploadBuffer = write;
        expect(real.vods).toHaveLength(1);
        expect((await send(rec, { matchId: right })).body).toMatchObject({ state: "processing", manifestAccepted: true });
      }
    };
    const replay = await make(rec);
    expect(await films()).toMatchObject([{ id: replay, matchId: right }]);
    expect((await schedule()).map((m) => m.id)).toEqual([right]);
  });

  it("withdraws a moved notice even when the phone still has the old match id", async () => {
    const right = await scheduled("Nacka");
    const rec = recording({ opponent: "Naka" });
    const put = (body: object) => p.call("PUT", "/api/broadcast/recording-only", { ...body, recordingId: ID }, phone);
    const old = await put({ on: true, team: "Hemmalaget", opponent: "Naka" });
    expect(old.status).toBe(200);
    await send(rec);
    await send(rec, { matchId: right });
    expect(await schedule()).toMatchObject([{ id: right, notLive: true }]);
    expect((await put({ on: false, matchId: old.body.matchId })).body.matchId).toBe(right);
    expect((await schedule())[0]).not.toHaveProperty("notLive");
  });

  it("tells viewers of the right match that it is on its way", async () => {
    const right = await scheduled("Bortalaget");
    await p.call("PUT", "/api/broadcast/recording-only", { on: true, team: "Hemmalaget", opponent: "Gästerna" }, phone);
    const rec = recording();
    await send(rec);
    await send(rec, { matchId: right });
    expect(await schedule()).toMatchObject([{ id: right, status: "planned", notLive: true }]);
  });
});

describe("the result, set when the replay is there", () => {
  it("is set on the replay and in the opponent's space", async () => {
    const rec = recording();
    const replay = await make(rec);
    p.wait(120);
    expect((await send(rec, { events: [...presses, score(61, 58, 100)] })).body.manifestAccepted).toBe(true);
    expect(real.vod(replay).result).toEqual({ home: 61, away: 58, setBy: "camera", setAt: iso(100) });
    expect((await guestSpaces.list())[0].result).toEqual({ home: 61, away: 58 });
  });

  it("never takes the place of the admin's newer one, but of an older", async () => {
    const rec = recording();
    const replay = await make(rec);
    p.wait(200);
    await p.call("PUT", `/api/vod/${replay}/result`, { home: 60, away: 58 }, ADMIN);
    expect((await send(rec, { events: [...presses, score(61, 58, 100)] })).body.manifestAccepted).toBe(true);
    expect(real.vod(replay).result).toMatchObject({ home: 60, setBy: "admin" });
    p.wait(200);
    await send(rec, { events: [...presses, score(62, 58, 300)] });
    expect(real.vod(replay).result).toMatchObject({ home: 62, setBy: "camera" });
  });

  it("is taken for a broadcast too, but never its match", async () => {
    const { id } = (await p.open({ name: "Läktaren", deviceId: "phone-1", team: "Hemmalaget", opponent: "Gästerna" }, phone)).body;
    await p.film(id, 60);
    await p.end(id);
    const was = real.vod(id).matchId;
    const right = await scheduled("Bortalaget");
    const rec = recording({ mode: "live", streamIds: [id], liveQuality: "low", events: [{ id: "l", type: "live", at: iso(0), streamId: id }] });
    await make(rec);
    p.wait(60);
    const answer = await send(rec, { matchId: right, events: [...rec.manifest.events as object[], score(61, 58, 100)] });
    expect(answer.body.manifestAccepted).toBe(true);
    expect(await films()).toMatchObject([{ id, matchId: was, awayTeam: "Gästerna", result: { home: 61, away: 58 } }]);
    expect(record().matchId).toBe(was);
  });
});

describe("what is not taken", () => {
  it("is another recording under the same id, one still being filmed, and one held up on the way", async () => {
    const right = await scheduled("Bortalaget");
    const rec = recording();
    await make(rec);
    const parts = rec.manifest.parts as { pieces: { bytes: number }[] }[];
    const changed = [{ ...parts[0], pieces: parts[0].pieces.slice(1) }];
    expect((await send(rec, { matchId: right, parts: changed })).body).toMatchObject({ state: "done", manifestAccepted: false });
    expect((await send(rec, { matchId: right, final: false })).body.manifestAccepted).toBe(false);
    expect((await send(rec, { matchId: right, sentAt: p.iso(-60_000) })).body.manifestAccepted).toBe(false);
    expect((await films())[0].matchId).not.toBe(right);
  });

  it("is anything for a match that is deleted", async () => {
    const right = await scheduled("Bortalaget");
    const rec = recording();
    const replay = await make(rec);
    await p.call("DELETE", `/api/vod/${replay}`, undefined, ADMIN);
    expect((await send(rec, { matchId: right })).body).toMatchObject({ state: "deleted", manifestAccepted: false });
    expect(await films()).toEqual([]);
    expect(JSON.stringify(record())).not.toMatch(/Hemmalaget|Gästerna|Bortalaget/);
  });

  it("is a match the admin has removed: the replay stays where it is", async () => {
    const gone = await scheduled("Bortalaget");
    const rec = recording();
    await make(rec);
    const was = (await films())[0].matchId;
    await p.call("DELETE", `/api/admin/matches/${gone}`, undefined, ADMIN);
    expect((await send(rec, { matchId: gone })).body).toMatchObject({ state: "done", manifestAccepted: false });
    expect((await films())[0].matchId).toBe(was);
  });
});

describe("a camera that stopped sending and filmed on (#300)", () => {
  const filmOn = async () => {
    const matchId = await scheduled("Bortalaget");
    const { id } = (await p.open({ name: "Läktaren", deviceId: "phone-1", matchId }, phone)).body;
    await p.film(id, 60);
    await p.end(id);
    p.wait(2);
    await p.call("PUT", "/api/broadcast/recording-only", { on: true, matchId }, phone);
    return { matchId, id: id as string };
  };
  const of = (id: string, seconds: number) => phoneRecording(START, [part(0, seconds)], {
    streamIds: [id], liveQuality: "high", events: [{ id: "l", type: "live", at: iso(0), streamId: id }],
  });
  const restLater = async (id: string) => (await schedule()).find((m) => m.id === id)!.restLater;

  it("has viewers told until the whole match is there", async () => {
    const { matchId, id } = await filmOn();
    expect(await restLater(matchId)).toBe(true);
    p.wait(60);
    await make(of(id, 120) as Phone);
    expect(await restLater(matchId)).toBeUndefined();
    expect((await films())[0].durationSeconds).toBe(120);
  });

  it("is not waited for when it filmed nothing more", async () => {
    const { matchId, id } = await filmOn();
    p.wait(60);
    expect((await send(of(id, 60) as Phone)).body).toMatchObject({ state: "not_needed", manifestAccepted: true });
    expect(await restLater(matchId)).toBeUndefined();
  });

  it("says nothing of a match another camera sent whole", async () => {
    const matchId = await scheduled("Bortalaget");
    const { id } = (await p.open({ name: "Sidan", deviceId: "phone-2", matchId }, camera(real, "cam-2"))).body;
    await p.film(id, 20);
    await p.end(id);
    p.wait(2);
    await p.call("PUT", "/api/broadcast/recording-only", { on: true, matchId }, phone);
    expect(await restLater(matchId)).toBeUndefined();
  });
});
