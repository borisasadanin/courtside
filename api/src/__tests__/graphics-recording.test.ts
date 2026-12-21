import { readFile } from "node:fs/promises";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { scoreboardAt, type SegmentRecord } from "../../../web/modules/scoreboard-rules.js";
import { GRAPHIC_VERSION } from "../graphics.js";
import { BadPiece, type repackPiece } from "../recording-repack.js";
import { isPhoneSegment, readPlaylist } from "../recording-timeline.js";
import graphicsRoutes from "../routes/graphics-routes.js";
import scoreboardRoutes from "../routes/scoreboard-routes.js";
import { scoreboardKey } from "../scoreboard.js";
import { recordings } from "../state.js";
import { ADMIN, Platform } from "./film-fakes.js";
import { camera, phoneRecording, recordingStorage } from "./recording-fakes.js";

const START = Date.parse("2026-12-12T12:00:00.000Z");
let platform: Platform;
let app: FastifyInstance;
let storage: ReturnType<typeof recordingStorage>;
let cameraHeaders: ReturnType<typeof camera>;
let bad: boolean;

const repack: typeof repackPiece = async (_init, path) => {
  const start = Number(await readFile(path, "utf-8"));
  if (bad && start < 30) throw new BadPiece("trasig");
  return Array.from({ length: 5 }, (_, i) => ({
    data: Buffer.from("phone"), start: start + i * 2, duration: 2, frames: 60, sound: 2,
  }));
};

beforeEach(async () => {
  platform = new Platform();
  storage = recordingStorage();
  platform.storage = storage as never;
  bad = false;
  await platform.start(new Date(START).toISOString());
  for (const how of ["log", "info", "warn", "error"] as const) vi.spyOn(console, how).mockImplementation(() => {});
  recordings["services"].repack = repack;
  cameraHeaders = camera(storage, "cam-a");
  app = Fastify();
  await app.register(graphicsRoutes);
  await app.register(scoreboardRoutes);
});

afterEach(async () => {
  await recordings.idle();
  await app.close();
  await platform.stop();
  vi.restoreAllMocks();
});

const playlist = (id: string) => storage.files.get(storage.vodPlaylistKey(id))!.toString();

it.each([false, true])("keeps the broadcast theme and layout through phone replacement and restoration (failed work: %s)", async (fail) => {
  const saved = await app.inject({
    method: "PUT", url: "/api/admin/graphics/club/default", headers: ADMIN, payload: { theme: "christmas" },
  });
  expect(saved.statusCode).toBe(200);
  const layout = await app.inject({
    method: "PUT", url: "/api/admin/graphics/layout", headers: ADMIN, payload: { layout: "right" },
  });
  expect(layout.statusCode).toBe(200);
  const matchId = await platform.match();
  const started = await platform.open({ name: "Läktaren", matchId }, cameraHeaders);
  expect(started.status).toBe(201);
  const id = started.body.id as string;
  await platform.film(id, 60);
  await platform.end(id);

  const old = playlist(id);
  const first = readPlaylist(old)[0];
  const records: SegmentRecord[] = [{ file: first.file, last: 1.9, changes: [[0, "own", 51], [0, "opponent", 49]] }];
  await storage.uploadBuffer(scoreboardKey(id, 1), JSON.stringify(records));
  const score = async () => (await app.inject({ url: `/api/vod/${id}/scoreboard`, headers: ADMIN })).json();
  const shown = async () => {
    let start = 0;
    const frags = readPlaylist(playlist(id)).map((s) => {
      const frag = { start, duration: s.duration, uri: `/api/media/${id}/${s.file}` };
      start += s.duration;
      return frag;
    });
    const answer = await score();
    const byFile = new Map<string, SegmentRecord>(answer.recordings[id].map((s: SegmentRecord) => [`${id}/${s.file}`, s]));
    return scoreboardAt(frags, byFile, 0);
  };
  const expectedGraphics = { theme: "christmas", version: GRAPHIC_VERSION, layout: "right" };
  expect((await score()).graphics).toEqual(expectedGraphics);
  expect(await shown()).toMatchObject({ own: 51, opponent: 49 });
  await app.inject({ method: "PUT", url: "/api/admin/graphics/club/default", headers: ADMIN, payload: { theme: "easter" } });
  await app.inject({ method: "PUT", url: "/api/admin/graphics/layout", headers: ADMIN, payload: { layout: "corner" } });

  const phone = phoneRecording(START, [{
    from: 0, seconds: 60, ended: "stop", data: {
      init: Buffer.from("header"),
      pieces: Array.from({ length: 6 }, (_, i) => ({ duration: 10, start: i * 10, data: Buffer.from(String(i * 10)) })),
    },
  }], {
    matchId, liveQuality: "low", streamIds: [id],
    events: [{ id: "live", type: "live", at: new Date(START).toISOString(), streamId: id }],
  });
  bad = fail;
  const recording = `/api/recordings/${phone.manifest.recordingId}`;
  const accepted = await platform.call("POST", "/api/recordings", { ...phone.manifest, sentAt: platform.iso() }, cameraHeaders);
  expect(accepted.body.need).toBe("all");
  for (const [name, data] of phone.files) storage.files.set(`uploads/${phone.manifest.recordingId}/${name}`, data);
  await platform.call("POST", recording + "/complete", { scope: "all" }, cameraHeaders);
  await recordings.idle();
  const status = await platform.call("GET", recording, undefined, cameraHeaders);
  expect(status.body.state).toBe(fail ? "failed" : "done");
  expect((await score()).graphics).toEqual(expectedGraphics);
  if (fail) {
    expect(playlist(id)).toBe(old);
    expect(await shown()).toMatchObject({ own: 51, opponent: 49 });
    return;
  }

  expect(readPlaylist(playlist(id)).every((s) => isPhoneSegment(s.file))).toBe(true);
  expect(await shown()).toBeNull();
  const key = `${id}/index.before-${phone.manifest.recordingId.slice(0, 8)}.m3u8`;
  expect(storage.files.get(key)?.toString()).toBe(old);
  await storage.uploadBuffer(storage.vodPlaylistKey(id), storage.files.get(key)!);
  expect((await score()).graphics).toEqual(expectedGraphics);
  expect(await shown()).toMatchObject({ own: 51, opponent: 49 });
});
