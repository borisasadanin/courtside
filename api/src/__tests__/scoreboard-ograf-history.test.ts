import Fastify from "fastify";
import { expect, it } from "vitest";
import scoreboardRoutes from "../routes/scoreboard-routes.js";
import dvrRoutes from "../routes/dvr.js";
import { appendOgrafEvent } from "../ograf-history.js";
import { streamMeta } from "../state.js";
import { ADMIN, Platform } from "./film-fakes.js";
import { camera, recordingStorage } from "./recording-fakes.js";

it("returns complete public history to live polls and replay", async () => {
  const platform = new Platform();
  const storage = recordingStorage();
  platform.storage = storage as never;
  await platform.start(new Date().toISOString());
  const app = Fastify();
  await app.register(scoreboardRoutes);
  try {
    const matchId = await platform.match();
    const started = await platform.open({ name: "Camera", matchId }, camera(storage, "cam-a"));
    const id = started.body.id as string;
    const show = { version: 1, id: "show", matchId, cameraId: "private-camera", matchTimeMs: 1000, type: "show-panel", durationMs: 5000 };
    await appendOgrafEvent(storage as never, id, matchId, show);
    const get = async (url: string) => (await app.inject({ url, headers: ADMIN })).json();
    const first = await get(`/api/streams/${id}/scoreboard`);
    expect(first.events).toEqual([{ version: 1, id: "show", matchId, matchTimeMs: 1000, type: "show-panel", durationMs: 5000 }]);
    await appendOgrafEvent(storage as never, id, matchId, { version: 1, id: "close", matchId, cameraId: "another-camera", matchTimeMs: 3000, type: "close", targetId: "show" });
    const next = await get(`/api/streams/${id}/scoreboard?after=${first.next}`);
    expect(next.events).toHaveLength(2);
    expect(JSON.stringify(next.events)).not.toContain("cameraId");
    await platform.end(id);
    expect((await get(`/api/vod/${id}/scoreboard`)).events).toEqual(next.events);
  } finally {
    await app.close();
    await platform.stop();
  }
});

it("reloads shared camera events and replacement picture anchors without changing an older film", async () => {
  const platform = new Platform();
  const storage = recordingStorage();
  platform.storage = storage as never;
  await platform.start(new Date().toISOString());
  let app = Fastify();
  await app.register(scoreboardRoutes);
  try {
    const oldMatch = await platform.match();
    const oldId = (await platform.open({ name: "Older", matchId: oldMatch }, camera(storage, "old"))).body.id as string;
    await appendOgrafEvent(storage as never, oldId, oldMatch, { version: 1, id: "old", matchId: oldMatch, cameraId: "old", matchTimeMs: 1000, type: "pause" });
    await platform.end(oldId);
    const matchId = await platform.match();
    const a = (await platform.open({ name: "A", matchId }, camera(storage, "cam-a"))).body.id as string;
    const b = (await platform.open({ name: "B", matchId }, camera(storage, "cam-b"))).body.id as string;
    const pause = { version: 1, id: "pause", matchId, cameraId: "cam-a", matchTimeMs: 12000, type: "pause" };
    const final = { version: 1, id: "final", matchId, cameraId: "cam-b", matchTimeMs: 20000, type: "final", reason: "confirmed" };
    await appendOgrafEvent(storage as never, a, matchId, pause);
    await appendOgrafEvent(storage as never, b, matchId, final);
    const get = async (url: string) => {
      const response = await app.inject({ url, headers: ADMIN });
      expect(response.statusCode).toBe(200);
      return response.json();
    };
    const expected = [{ version: 1, id: "pause", matchId, matchTimeMs: 12000, type: "pause" }, { version: 1, id: "final", matchId, matchTimeMs: 20000, type: "final", reason: "confirmed" }];
    expect((await get(`/api/streams/${a}/scoreboard`)).events).toEqual(expected);
    expect((await get(`/api/streams/${b}/scoreboard`)).events).toEqual(expected);
    await platform.end(a);
    await platform.end(b);
    const older = await get(`/api/vod/${oldId}/scoreboard`);
    await storage.updateVodEntry(a, { localRecording: { recordingId: "replacement" } } as never);
    await storage.uploadBuffer(`${a}/p1.scoreboard.json`, JSON.stringify([{ file: "p1_old.ts", last: 2, changes: [], matchAnchors: [[1, 12000]] }]));
    await storage.uploadBuffer(`${a}/p1000.scoreboard.json`, JSON.stringify([{ file: "p1000_new.ts", last: 2, changes: [], matchAnchors: [[0.5, 12000]] }]));
    await app.close();
    app = Fastify();
    await app.register(scoreboardRoutes);
    const replay = await get(`/api/vod/${a}/scoreboard`);
    expect(replay.events).toEqual(expected);
    expect(replay.recordings[a]).toEqual(expect.arrayContaining([
      expect.objectContaining({ file: "p1_old.ts", matchAnchors: [[1, 12000]] }),
      expect.objectContaining({ file: "p1000_new.ts", matchAnchors: [[0.5, 12000]] }),
    ]));
    expect(await get(`/api/vod/${oldId}/scoreboard`)).toEqual(older);
  } finally {
    await app.close();
    await platform.stop();
  }
});

it("lets a delayed viewer finish a sealed part after the camera collector has gone", async () => {
  const platform = new Platform();
  const storage = recordingStorage();
  platform.storage = storage as never;
  await platform.start();
  const app = Fastify();
  await app.register(dvrRoutes);
  try {
    const matchId = await platform.match();
    const id = (await platform.open({ name: "Camera", matchId }, camera(storage, "cam-a"))).body.id as string;
    const meta = streamMeta.get(id)!;
    meta.graphics = { ...meta.graphics!, cameraControlled: true };
    await platform.end(id);
    await storage.uploadBuffer(`${id}/p1.m3u8`, "#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2.0,\np1_a.ts\n#EXT-X-ENDLIST\n");
    const reply = await app.inject({ url: `/api/streams/${id}/dvr.m3u8`, headers: ADMIN });
    expect(reply.statusCode).toBe(200);
    expect(reply.body).toContain(`#EXTINF:2.0,\n/api/media/${id}/p1_a.ts\n#EXT-X-ENDLIST`);
  } finally {
    await app.close();
    await platform.stop();
  }
});
