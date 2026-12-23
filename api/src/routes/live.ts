/**
 * A private match, live, for the club's own admin. Its address at Restreamer is
 * told to no one (viewer-app/secret-names.ts), so the picture goes through here.
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { streamMeta, type StreamMeta } from "../state.js";
import { seesPrivate } from "../viewer-app/sight.js";
import { viewerApp } from "../viewer-app/viewer-app.js";

async function privateStream(id: string, request: FastifyRequest): Promise<StreamMeta | null> {
  const meta = streamMeta.get(id);
  return meta?.liveOnly && !meta.stoppedAt && (await seesPrivate(request)) ? meta : null;
}

export default async function liveRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("onSend", async (_request, reply) => { reply.header("Cache-Control", "no-store"); });

  app.get<{ Params: { id: string } }>("/api/streams/:id/live.m3u8", async (request, reply) => {
    const { id } = request.params;
    const meta = await privateStream(id, request);
    const playlist = meta && (await viewerApp().ownPlaylist(id, meta));
    if (!playlist) return reply.code(404).send({ error: "Stream not found" });
    return reply.type("application/vnd.apple.mpegurl").send(playlist);
  });

  app.get<{ Params: { id: string; revision: string; file: string } }>("/api/streams/:id/live/:revision/:file", async (request, reply) => {
    const { id, revision, file } = request.params;
    const meta = await privateStream(id, request);
    const segment = meta && (await viewerApp().ownSegment(id, revision, file).catch(() => null));
    if (!segment) return reply.code(404).send({ error: "Stream not found" });
    return reply.type("video/mp2t").send(segment);
  });
}
