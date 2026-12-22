/**
 * DVR playlist route — serves a growing HLS EVENT playlist from segments
 * already collected by SegmentCollector and stored in MinIO.
 *
 * Viewers use this instead of the memfs live playlist, gaining a catch-up
 * window that covers the entire stream duration (up to ~2 hours).
 */
import type { FastifyInstance } from "fastify";
import { requireViewerAuth } from "../auth.js";
import { streamMeta, collectors, minio } from "../state.js";
import { markFeedRestarts, rewriteSegmentUris } from "../playlist-rewrite.js";

export default async function dvrRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Params: { id: string } }>(
    "/api/streams/:id/dvr.m3u8",
    async (request, reply) => {
      if (!requireViewerAuth(request, reply)) return;

      const { id } = request.params;
      const meta = streamMeta.get(id);

      if (!meta) {
        return reply.code(404).send({ error: "Stream not found" });
      }

      const collector = collectors.get(id);
      const segments = collector?.getSegmentTimeline() ?? [];

      if (segments.length === 0) {
        if (meta.graphics?.cameraControlled && (meta.pausedAt || meta.stoppedAt)) {
          // The collector is removed before the part is sealed. As soon as the
          // stored part is ready, keep the same segment URIs for lagging viewers.
          const part = await minio.readFileIfExists(`${id}/p${meta.partNumber}.m3u8`).catch(err => {
            request.log.warn(err, "Could not read the completed DVR part");
            return null;
          });
          if (part) {
            const playlist = rewriteSegmentUris(part, file => `/api/media/${id}/${file}`);
            return reply.type("application/vnd.apple.mpegurl")
              .header("Cache-Control", "no-cache, no-store")
              .send(markFeedRestarts(playlist));
          }
        }
        // No segments yet — return a minimal playlist so HLS.js retries
        return reply
          .type("application/vnd.apple.mpegurl")
          .header("Cache-Control", "no-cache, no-store")
          .send("#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:0\n");
      }

      const maxDuration = Math.ceil(
        Math.max(...segments.map((s) => s.duration))
      );

      const lines = [
        "#EXTM3U",
        "#EXT-X-VERSION:3",
        "#EXT-X-PLAYLIST-TYPE:EVENT",
        `#EXT-X-TARGETDURATION:${maxDuration}`,
        "#EXT-X-MEDIA-SEQUENCE:0",
      ];

      for (const seg of segments) {
        // Add program date time for accurate timeline
        const dt = new Date(seg.savedAt).toISOString();
        lines.push(`#EXT-X-PROGRAM-DATE-TIME:${dt}`);
        lines.push(`#EXTINF:${seg.duration.toFixed(6)},`);
        lines.push(`/api/media/${seg.key}`);
      }

      // If stream is stopped, close the playlist so HLS.js knows it's finite
      if (meta.stoppedAt) {
        lines.push("#EXT-X-ENDLIST");
      }

      const playlist = markFeedRestarts(lines.join("\n") + "\n");

      return reply
        .type("application/vnd.apple.mpegurl")
        .header("Cache-Control", "no-cache, no-store")
        .send(playlist);
    }
  );
}
