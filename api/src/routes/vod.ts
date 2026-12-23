/**
 * VOD routes: list, get, update, delete recorded matches.
 *
 * They speak of films (films.ts): the recordings of one camera and one match
 * are one, and the id of any of them works everywhere (#266).
 */
import type { FastifyInstance } from "fastify";
import { requireApiKey, requireViewerAuth, requireAdminAuth, requireBroadcasterAuth, isValidAdminToken } from "../auth.js";
import { config } from "../config.js";
import { minio, guestSpaces, streamMeta } from "../state.js";
import { filmPlaylist, finished, groupFilms, presentFilm, recordingsOfFilm } from "../films.js";
import { deleteFilm, logDeletion } from "../erasure.js";
import { matchCover } from "../match-images.js";
import type { MatchResult, VodEntry } from "../types.js";
import { isLiveOnly } from "../viewer-app/live-only.js";
import { decided, TRY_AGAIN } from "../viewer-app/privacy.js";
import { hiddenFrom } from "../viewer-app/sight.js";

/** How long after a match the camera may still report its result. After that, only the admin. */
export const CAMERA_RESULT_WINDOW_MS = 24 * 60 * 60 * 1000;

/** A score is a whole number of points, 0–999, whatever the sport. */
function isScore(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 999;
}

/** Whether the request carries the admin's own credentials (session or API key). */
function isAdminRequest(headers: Record<string, string | string[] | undefined>): boolean {
  const token = headers["x-admin-token"];
  if (typeof token === "string" && isValidAdminToken(token)) return true;
  return !!config.API_KEY && headers["x-api-key"] === config.API_KEY;
}

export default async function vodRoutes(app: FastifyInstance): Promise<void> {
  /**
   * GET /api/vod/:id/playlist.m3u8 — the stitched film.
   *
   * Served here rather than straight from storage so the segment URIs can be
   * pointed at the media route. That indirection is what lets the bucket be
   * private: a recording is reachable only by someone the API has authorised.
   */
  app.get<{ Params: { id: string } }>(
    "/api/vod/:id/playlist.m3u8",
    async (request, reply) => {
      if (!requireViewerAuth(request, reply)) return;

      const { id } = request.params;
      if (!/^[A-Za-z0-9_-]+$/.test(id)) {
        return reply.code(400).send({ error: "invalid_id" });
      }

      if ((await hiddenFrom(request)).stream(id)) {
        return reply.code(404).send({ error: "Recording not found" });
      }

      // Without the index the recording itself still plays, as it always has
      const vods = await minio.readVodIndex().catch((err): VodEntry[] => {
        request.log.warn(err, "Could not read the recordings");
        return [];
      });
      const recordings = recordingsOfFilm(vods, id);
      const playlist = await filmPlaylist(recordings.length > 0 ? recordings : [{ id }]);
      if (!playlist) {
        return reply.code(404).send({ error: "Recording not found" });
      }

      return reply
        .type("application/vnd.apple.mpegurl")
        .header("Cache-Control", "no-cache")
        .send(playlist);
    }
  );

  // GET /api/vod — List all VOD recordings
  app.get("/api/vod", async (request, reply) => {
    if (!requireViewerAuth(request, reply)) return;

    try {
      const [entries, clips] = await Promise.all([minio.readVodIndex(), minio.readClipsIndex()]);
      // Sort by date descending (newest first), only return completed recordings
      // Filter out entries shorter than 10s (likely no actual recording data)
      const hidden = await hiddenFrom(request);
      const sorted = groupFilms(entries)
        .filter((recordings) => !recordings.some((r) => hidden.stream(r.id)))
        .map((recordings) => ({ recordings, film: presentFilm(recordings) }))
        .filter(({ film }) => film.stoppedAt && (film.durationSeconds === undefined || film.durationSeconds >= 10))
        .sort((a, b) => new Date(b.film.createdAt).getTime() - new Date(a.film.createdAt).getTime());
      return reply.send(sorted.map(({ recordings, film }) => ({ ...film, cover: matchCover(film, clips, recordings) })));
    } catch (err) {
      request.log.error(err, "Failed to read VOD index");
      return reply.code(500).send({ error: "Failed to load recordings" });
    }
  });

  // GET /api/vod/:id — Get a specific VOD entry
  app.get<{ Params: { id: string } }>("/api/vod/:id", async (request, reply) => {
    if (!requireViewerAuth(request, reply)) return;

    const { id } = request.params;
    try {
      const [entries, clips] = await Promise.all([minio.readVodIndex(), minio.readClipsIndex()]);
      const recordings = recordingsOfFilm(entries, id);
      if (recordings.length === 0 || (await hiddenFrom(request)).stream(id)) {
        return reply.code(404).send({ error: "Recording not found" });
      }
      const film = presentFilm(recordings);
      return reply.send({ ...film, cover: matchCover(film, clips, recordings) });
    } catch (err) {
      request.log.error(err, "Failed to read VOD entry");
      return reply.code(500).send({ error: "Failed to load recording" });
    }
  });

  // PUT /api/vod/:id — Update VOD metadata (admin, requires API key)
  app.put<{ Params: { id: string }; Body: Partial<VodEntry> }>(
    "/api/vod/:id",
    async (request, reply) => {
      if (!requireApiKey(request, reply)) return;

      const { id } = request.params;
      const allowedFields = [
        "matchTitle", "location", "homeTeam", "awayTeam", "matchDate",
      ] as const;

      const update: Partial<VodEntry> = {};
      for (const field of allowedFields) {
        if (request.body[field] !== undefined) {
          (update as Record<string, unknown>)[field] = request.body[field];
        }
      }

      try {
        // Every recording names the match, for the clips and the next reader of it
        const ids = recordingsOfFilm(await minio.readVodIndex(), id).map((r) => r.id);
        for (const recording of ids.length > 0 ? ids : [id]) await minio.updateVodEntry(recording, update);
        return reply.send({ ok: true });
      } catch (err) {
        request.log.error(err, "Failed to update VOD entry");
        return reply.code(500).send({ error: "Failed to update recording" });
      }
    }
  );

  // PUT /api/vod/:id/result — Set the final score { home, away }.
  // The camera reports it right after the match; the admin can set or correct it any time.
  // `at` is when the camera was told, for one that could not be sent at once (#268).
  app.put<{ Params: { id: string }; Body: { home?: unknown; away?: unknown; at?: unknown } | undefined }>(
    "/api/vod/:id/result",
    async (request, reply) => {
      const asAdmin = isAdminRequest(request.headers);
      if (!asAdmin && !(await requireBroadcasterAuth(request, reply))) return;

      const { home, away, at } = request.body ?? {};
      if (!isScore(home) || !isScore(away)) {
        return reply.code(400).send({ error: "invalid_result", message: "Resultatet ska vara två heltal mellan 0 och 999" });
      }

      const { id } = request.params;
      try {
        const recordings = recordingsOfFilm(await minio.readVodIndex(), id);
        if (recordings.length === 0) {
          const liveOnly = await decided(isLiveOnly(id));
          if (liveOnly === "unknown") return reply.code(503).send(TRY_AGAIN);
          if (liveOnly) {
            return reply.code(409).send({ error: "live_only", message: "Laget visas bara live. Matchen sparas inte, så resultatet kan inte sparas här." });
          }
          return reply.code(404).send({ error: "not_found", message: "Inspelningen hittades inte" });
        }
        const film = presentFilm(recordings);
        const told = !asAdmin && typeof at === "string" ? Date.parse(at) : NaN;
        const setAt = Number.isNaN(told) ? Date.now() : Math.min(told, Date.now());
        // A camera reporting late must never overwrite what the admin corrected since.
        if (!asAdmin && film.stoppedAt && setAt - new Date(film.stoppedAt).getTime() > CAMERA_RESULT_WINDOW_MS) {
          return reply.code(403).send({ error: "result_locked", message: "Resultatet kan nu bara ändras av admin i Hantera" });
        }
        // One that waited on the phone gives way to anything set after it. It
        // is answered as done, so the camera does not send it again.
        if (!Number.isNaN(told) && film.result && Date.parse(film.result.setAt) > setAt) {
          request.log.info(`Late result for ${id} ignored: ${film.result.setBy} has set one since`);
          return reply.send(film.result);
        }

        const result: MatchResult = { home, away, setBy: asAdmin ? "admin" : "camera", setAt: new Date(setAt).toISOString() };
        if (!(await minio.updateVodEntry(recordings[0].id, { result }))) {
          return reply.code(404).send({ error: "not_found", message: "Inspelningen hittades inte" });
        }
        // One result per film, whichever recording it was set on before
        for (const r of recordings.slice(1)) if (r.result) await minio.updateVodEntry(r.id, { result: undefined });
        request.log.info(`Result for ${id}: ${home}–${away} (${result.setBy})`);
        // The guest space keeps its own copy, for after the match is deleted (#52).
        for (const r of recordings) {
          await guestSpaces.noteResult(r.id, result).catch((err) => request.log.error(err, "Could not copy the result to the guest space"));
        }
        return reply.send(result);
      } catch (err) {
        request.log.error(err, "Failed to save result");
        return reply.code(500).send({ error: "save_failed", message: "Kunde inte spara resultatet" });
      }
    }
  );

  // PUT /api/vod/:id/cover — Choose one of the match's highlights as its cover (admin).
  // { clipId: null } goes back to the automatic choice.
  app.put<{ Params: { id: string }; Body: { clipId?: unknown } | undefined }>(
    "/api/vod/:id/cover",
    async (request, reply) => {
      if (!requireAdminAuth(request, reply)) return;

      const { id } = request.params;
      const clipId = request.body?.clipId;
      if (clipId !== null && typeof clipId !== "string") {
        return reply.code(400).send({ error: "invalid_clip", message: "Välj ett klipp" });
      }
      try {
        const [entries, clips] = await Promise.all([minio.readVodIndex(), minio.readClipsIndex()]);
        const recordings = recordingsOfFilm(entries, id);
        if (recordings.length === 0) {
          return reply.code(404).send({ error: "not_found", message: "Inspelningen hittades inte" });
        }
        const ids = new Set(recordings.map((r) => r.id));
        // Only a highlight of this match, and one that has a picture.
        if (clipId !== null && !clips.some((c) => c.id === clipId && ids.has(c.streamId) && c.thumbnailUrl)) {
          return reply.code(400).send({ error: "invalid_clip", message: "Klippet har ingen bild från den här matchen" });
        }
        const coverClipId = clipId ?? undefined;
        await minio.updateVodEntry(recordings[0].id, { coverClipId });
        return reply.send({ cover: matchCover({ ...recordings[0], coverClipId }, clips, recordings) ?? null });
      } catch (err) {
        request.log.error(err, "Failed to save cover");
        return reply.code(500).send({ error: "save_failed", message: "Kunde inte spara omslagsbilden" });
      }
    }
  );

  // DELETE /api/vod/:id/result — Remove the score (admin).
  app.delete<{ Params: { id: string } }>("/api/vod/:id/result", async (request, reply) => {
    if (!requireAdminAuth(request, reply)) return;

    try {
      const recordings = recordingsOfFilm(await minio.readVodIndex(), request.params.id);
      if (recordings.length === 0) {
        return reply.code(404).send({ error: "not_found", message: "Inspelningen hittades inte" });
      }
      for (const r of recordings) await minio.updateVodEntry(r.id, { result: undefined });
      return reply.code(204).send();
    } catch (err) {
      request.log.error(err, "Failed to remove result");
      return reply.code(500).send({ error: "save_failed", message: "Kunde inte ta bort resultatet" });
    }
  });

  // DELETE /api/vod/:id — Delete a match, every recording of it, its files and its clips (admin).
  // ?onRequest=1 notes in the deletion log that someone asked for it.
  app.delete<{ Params: { id: string }; Querystring: { onRequest?: string } }>("/api/vod/:id", async (request, reply) => {
    if (!requireAdminAuth(request, reply)) return;

    const { id } = request.params;
    try {
      const recordings = recordingsOfFilm(await minio.readVodIndex(), id);
      const ids = recordings.length > 0 ? recordings.map((r) => r.id) : [id];
      const title = recordings[0]?.matchTitle;
      // The film's earlier recordings can be there while it is still being made,
      // and what comes after the deletion would be left behind.
      if (ids.some((r) => streamMeta.has(r) && !streamMeta.get(r)!.stoppedAt)) {
        return reply.code(409).send({ error: "still_live", message: "Matchen sänds just nu. Avsluta sändningen först." });
      }
      // A playlist still being stitched must not be written after its match is gone
      await finished(ids);
      const erased = await deleteFilm(minio, ids);
      request.log.info(`Deleted VOD ${id}: ${erased.files} files, ${erased.clips.length} clips`);
      if (!erased.found) {
        return reply.code(404).send({ error: "Recording not found" });
      }
      await logDeletion(minio, {
        what: "match",
        id: ids[0],
        match: title,
        onRequest: request.query.onRequest === "1",
        files: erased.files,
        clips: erased.clips.length,
      }).catch((err) => request.log.error(err, "Could not write the deletion log"));
      return reply.code(204).send();
    } catch (err) {
      request.log.error(err, "Failed to delete VOD entry");
      return reply.code(500).send({ error: "Failed to delete recording" });
    }
  });
}
