/** A private team's match is only shown live: nothing of it reaches storage (kontrakt-v1 section 4). */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { collectors, matches, streamMeta, teams } from "../state.js";
import { config } from "../config.js";
import { recoverAfterRestart } from "../routes/streams.js";
import { restoreStreamMeta, resetStreamMetaRestore } from "../stream-meta-store.js";
import { createViewerToken } from "../auth.js";
import { LIVE_ONLY_KEY, liveOnlyStreams, noteLiveOnly } from "../viewer-app/live-only.js";
import { ADMIN } from "./film-fakes.js";
import { ViewerPlatform } from "./viewer-fakes.js";

let p: ViewerPlatform;
let t: Awaited<ReturnType<ViewerPlatform["openTeam"]>>;
beforeEach(async () => { p = new ViewerPlatform(); await p.start(); t = await p.openTeam(); });
afterEach(() => p.stop());

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never;
/** Everything there is of a match, but what the club has decided and that the stream was. */
const kept = () => [
  ...[...p.storage.files.keys()].filter((k) => !k.startsWith("config/")),
  ...p.storage.vods.map((v) => v.id), ...p.storage.clips.map((c) => c.id),
];

const manifest = (id: string, more: object = {}) => ({
  version: 1, recordingId: "0f7c8a52-3b1d-4c6e-9a70-5d2e8b4f1c33", sentAt: p.iso(), final: true, mode: "live", streamIds: [id], matchId: null,
  cameraName: "Läktaren", team: "Hemmalaget", opponent: "Gästerna", matchDate: "2026-12-12",
  startedAt: "2026-12-12T12:00:00.000Z", endedAt: "2026-12-12T12:30:00.000Z", events: [], liveQuality: "low",
  parts: [{ n: 1, startedAt: "2026-12-12T12:00:00.000Z", quality: "high", bitrate: 5e6, initBytes: 800, ended: "pause", pieces: [{ n: 1, start: 0, duration: 10, bytes: 1000 }] }],
  ...more,
});

describe.each(["invitation", "closed"])("a team with %s", (viewerAccess) => {
  it("leaves nothing in storage from start to stop, through a break, a dropout and a restart", async () => {
    await p.admin("PUT", `/teams/${t.teamId}/access`, { viewerAccess });
    const id = await p.broadcast(t.matchId);
    expect(streamMeta.get(id)?.liveOnly).toBe(true);
    await p.send(id, 10);
    expect((await p.pause(id)).status).toBe(200);
    expect((await p.resume(id)).status).toBe(200);
    await p.send(id, 10);
    p.wait(60);
    await p.send(id, 10, { restart: true });
    await p.settle();
    expect(collectors.size).toBe(0);

    // The server starts over in the middle of it
    streamMeta.clear();
    resetStreamMetaRestore();
    const restored = await restoreStreamMeta(p.storage as never, log);
    expect(restored).toEqual([id]);
    const meta = streamMeta.get(id)!;
    expect(meta.liveOnly).toBe(true);
    await recoverAfterRestart(id, meta, log);
    expect(collectors.size).toBe(0);
    await p.send(id, 10);
    expect((await p.pause(id, { type: "timeout" })).status).toBe(200);
    expect((await p.resume(id)).status).toBe(200);
    await p.end(id);
    expect(p.processes.size).toBe(0);
    expect(p.count).toEqual({ active: 0, paused: 0 });
    expect(kept()).toEqual([]);
  });
});

it("refuses highlights with a text the camera can show", async () => {
  const id = await p.broadcast(t.matchId);
  await p.send(id, 10);
  for (const body of [{}, { clientId: "press-0001", timestamp: p.iso() }]) {
    const res = await p.call("POST", `/api/streams/${id}/clip`, body);
    expect(res).toMatchObject({ status: 409, body: { error: "live_only", message: expect.stringContaining("bara live") } });
  }
  expect(kept()).toEqual([]);
});

it("does not take the phone's own recording, by stream, by match or by name", async () => {
  const id = await p.broadcast(t.matchId);
  await p.send(id, 10);
  await p.end(id);
  for (const more of [{}, { streamIds: [], matchId: t.matchId, team: "X", opponent: "Y", mode: "local" }, { streamIds: [], mode: "local" }]) {
    const res = await p.call("POST", "/api/recordings", manifest(id, more));
    expect(res).toMatchObject({ status: 409, body: { error: "live_only", message: expect.stringContaining("finns kvar i telefonen") } });
  }
  expect(kept()).toEqual([]);
});

it("does not promise a film afterwards", async () => {
  const res = await p.call("PUT", "/api/broadcast/recording-only", { on: true, homeTeam: "Hemmalaget", awayTeam: "Gästerna", matchId: t.matchId });
  expect(res).toMatchObject({ status: 409, body: { error: "live_only" } });
});

it("stands until the broadcast is over, and the choice cannot be changed meanwhile", async () => {
  const id = await p.broadcast(t.matchId);
  expect((await p.admin("PUT", `/teams/${t.teamId}/access`, { viewerAccess: "closed" })).status).toBe(409);
  await p.end(id);
  expect((await p.admin("PUT", `/teams/${t.teamId}/access`, { viewerAccess: "closed" })).status).toBe(200);
});

it("records every other team as before", async () => {
  await p.team("Andralaget");
  const id = await p.broadcast(undefined, { team: "Andralaget", opponent: "Gästerna" });
  expect(streamMeta.get(id)).not.toHaveProperty("liveOnly");
  await p.film(id, 20);
  await p.end(id);
  expect(p.storage.vods.map((v) => v.id)).toEqual([id]);
  expect((await p.call("GET", `/api/vod/${id}`, undefined, ADMIN)).status).toBe(200);
});

describe("the teams of a match on air", () => {
  const change = (id: string, body: object) => p.call("PUT", `/api/admin/matches/${id}`, body);
  const refused = { status: 409, body: { error: expect.stringContaining("när sändningen är slut") } };

  it("cannot make a recorded match private, nor a private one open", async () => {
    await p.team("Andralaget");
    const m = await p.call("POST", "/api/admin/matches", { date: "2026-12-12", ownTeamName: "Andralaget", opponentName: "Gästerna" });
    const recorded = await p.broadcast(m.body.id);
    expect(await change(m.body.id, { ownTeamName: "Hemmalaget" })).toMatchObject(refused);
    expect((await change(m.body.id, { opponentName: "Bortalaget", time: "15:00" })).status).toBe(200);
    const priv = await p.broadcast(t.matchId, { name: "Andra kameran" });
    expect(await change(t.matchId, { ownTeamName: "Andralaget" })).toMatchObject(refused);
    expect((await change(t.matchId, { time: "16:00" })).status).toBe(200);
    await p.end(recorded);
    await p.end(priv);
    expect((await change(m.body.id, { ownTeamName: "Hemmalaget" })).status).toBe(200);
  });

  it("can be put right when the camera did not say which", async () => {
    const id = await p.broadcast(undefined, { team: "Hemmalagett", opponent: "Bortalaget" });
    const { matchId } = streamMeta.get(id)!;
    expect((await change(matchId!, { ownTeamName: "Hemmalaget" })).status).toBe(200);
    expect(streamMeta.get(id)?.liveOnly).toBe(true);
  });

  it("cannot be merged into another choice", async () => {
    const open = await p.team("Dubblett");
    const m = await matches.create({ date: "2026-12-12", ownTeamName: "Dubblett", opponentName: "Gästerna" });
    const merge = () => p.call("POST", `/api/admin/teams/${t.teamId}/merge`, { from: open });
    for (const matchId of [m.id, t.matchId]) {
      const id = await p.broadcast(matchId);
      expect(await merge()).toMatchObject(refused);
      await p.end(id);
    }
    expect((await merge()).status).toBe(200);
    expect((await teams.viewerSettings(t.teamId))?.viewerAccess).toBe("invitation");
  });
});

it.each(["https://central.example.com", ""])("asks the camera to try again when storage cannot say, with SPORTALONG_URL '%s'", async (url) => {
  await p.team("Andralaget");
  const id = await p.broadcast(undefined, { team: "Andralaget", opponent: "Gästerna" });
  await p.film(id, 20);
  await p.end(id);
  streamMeta.delete(id);
  Object.assign(config, { SPORTALONG_URL: url });
  const { readVodIndex } = p.storage;
  p.storage.readVodIndex = async () => { throw new Error("down"); };
  expect(await p.call("POST", `/api/streams/${id}/clip`, { clientId: "press-0001", timestamp: p.iso(-15_000) })).toMatchObject({ status: 503, body: { error: "try_again" } });
  p.storage.readVodIndex = readVodIndex;
  const { privateTeams } = teams;
  teams.privateTeams = async () => { throw new Error("down"); };
  expect((await p.call("PUT", "/api/broadcast/recording-only", { on: true, team: "Andralaget", opponent: "X" })).status).toBe(503);
  // The code the camera waits and starts again on
  expect(await p.call("POST", "/api/streams", { name: "Kamera" })).toMatchObject({ status: 409, body: { error: "restreamer_not_ready" } });
  teams.privateTeams = privateTeams;
});

describe("a club that uses the viewer app but has no private team", () => {
  let open: ViewerPlatform;
  beforeEach(async () => { await p.stop(); open = new ViewerPlatform(); await open.start(); await open.team("Öppna laget"); });
  afterEach(async () => { await open.stop(); await p.start(); });

  it("goes on air as always when the schedule cannot be read", async () => {
    const { summary } = matches;
    matches.summary = async () => { throw new Error("down"); };
    try {
      const res = await open.call("POST", "/api/streams", { name: "Kamera", matchId: "m-1", team: "Öppna laget", opponent: "Gästerna" });
      expect(res.status).toBe(201);
      expect(streamMeta.get((res.body as { id: string }).id)?.liveOnly).toBeFalsy();
    } finally {
      matches.summary = summary;
    }
  });

  it("waits when the teams cannot be read, as one may be private", async () => {
    const { privateTeams } = teams;
    teams.privateTeams = async () => { throw new Error("down"); };
    try {
      expect(await open.call("POST", "/api/streams", { name: "Kamera" })).toMatchObject({ status: 409, body: { error: "restreamer_not_ready" } });
    } finally {
      teams.privateTeams = privateTeams;
    }
  });
});

describe("a match whose camera never said a team the club has", () => {
  const listed = async () => (await p.call("GET", "/api/matches", undefined, { authorization: `Bearer ${createViewerToken()}` })).body;

  beforeEach(async () => { await p.admin("PUT", `/teams/${t.teamId}/access`, { viewerAccess: "invitation" }); });
  afterEach(() => { vi.useRealTimers(); });

  it("is still hidden after more than a year", async () => {
    await noteLiveOnly({ id: "old", at: "2024-01-01T12:00:00.000Z", matchId: "m-old" });
    await noteLiveOnly({ id: "older", at: "2024-01-01T12:00:00.000Z" });
    await noteLiveOnly({ id: "new", at: new Date().toISOString() });
    expect((await liveOnlyStreams()).map((s) => s.id)).toEqual(["old", "new"]);
  });

  it("is hidden also while it could not be noted, and is noted later", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { uploadBuffer } = p.storage;
    p.storage.uploadBuffer = async (key, body) => { if (key === LIVE_ONLY_KEY) throw new Error("down"); await uploadBuffer(key, body); };
    await expect(noteLiveOnly({ id: "s1", at: new Date().toISOString(), matchId: "m1" })).rejects.toThrow("down");
    expect((await liveOnlyStreams()).map((s) => s.id)).toContain("s1");
    p.storage.uploadBuffer = uploadBuffer;
    await vi.advanceTimersByTimeAsync(31_000);
    expect(String(p.storage.files.get(LIVE_ONLY_KEY))).toContain("s1");
    expect(JSON.stringify(await listed())).not.toContain("Hemmalaget");
  });
});

it("does not let a new name make a team private while it is on air", async () => {
  await p.admin("PUT", `/teams/${t.teamId}/access`, { viewerAccess: "invitation" });
  await p.call("DELETE", `/api/admin/teams/${t.teamId}`);
  const other = await p.team("Andralaget");
  const id = await p.broadcast(undefined, { team: "Andralaget", opponent: "Bortalaget" });
  const rename = (name: string) => p.call("PUT", `/api/admin/teams/${other}`, { name });
  expect((await rename("Hemmalaget")).status).toBe(409);
  expect((await teams.viewerSettings(other))?.viewerAccess).toBeUndefined();
  expect((await rename("Tredjelaget")).status).toBe(200);
  await p.end(id);
  expect((await rename("Hemmalaget")).status).toBe(200);
  expect((await teams.viewerSettings(other))?.viewerAccess).toBe("invitation");
});
