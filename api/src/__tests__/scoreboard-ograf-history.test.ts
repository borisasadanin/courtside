import Fastify from "fastify";
import { expect, it } from "vitest";
import scoreboardRoutes from "../routes/scoreboard-routes.js";
import { appendOgrafEvent } from "../ograf-history.js";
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
