/**
 * Admin routes: storage info, admin token verification.
 */
import type { FastifyInstance } from "fastify";
import { requireAdminAuth } from "../auth.js";
import { config } from "../config.js";
import { groupFilms, presentFilm } from "../films.js";
import { minio, oscManager, streamMeta } from "../state.js";
import { orphanClips, readDeletionLog } from "../erasure.js";
import { runPreflight, overallStatus } from "../preflight.js";
import { plan, removeData, removeSelf } from "../teardown.js";
import { NotNow, startUpdate, updateInfo } from "../update.js";
import { viewerApp } from "../viewer-app/viewer-app.js";

export default async function adminRoutes(app: FastifyInstance): Promise<void> {
  // GET /api/admin/storage — Get storage usage info (admin)
  app.get("/api/admin/storage", async (request, reply) => {
    if (!requireAdminAuth(request, reply)) return;

    try {
      const [entries, clips] = await Promise.all([minio.readVodIndex(), minio.readClipsIndex()]);
      // One row per film, however many recordings it is made of (#266)
      const films = groupFilms(entries)
        .map((recordings) => ({ recordings, film: presentFilm(recordings) }))
        .filter(({ film }) => film.stoppedAt);
      const storageInfo = await minio.getStorageInfo(films.flatMap(({ recordings }) => recordings));
      const sizes = new Map(storageInfo.vods.map((v) => [v.id, v.sizeBytes]));
      const clipSummary = (c: (typeof clips)[number]) => ({ id: c.id, label: c.label, createdAt: c.createdAt, thumbnailUrl: c.thumbnailUrl });

      // Merge VOD metadata with size info
      const vods = films
        .map(({ film }) => ({
          ...film,
          sizeBytes: film.recordingIds.reduce((sum, id) => sum + (sizes.get(id) || 0), 0),
          clips: clips.filter((c) => film.recordingIds.includes(c.streamId)).map(clipSummary),
        }))
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

      const capacityBytes = config.MINIO_STORAGE_CAPACITY_GB * 1024 * 1024 * 1024;

      return reply.send({
        totalBytes: storageInfo.totalBytes,
        capacityBytes,
        vodCount: vods.length,
        vods,
        // Clips left behind by a match deleted before clips went with it
        orphanClips: orphanClips(clips, new Set(entries.map((e) => e.id)), new Set(streamMeta.keys())).map(clipSummary),
      });
    } catch (err) {
      request.log.error(err, "Failed to get storage info");
      return reply.code(500).send({ error: "Failed to get storage info" });
    }
  });

  // GET /api/admin/deletions — What has been deleted, newest first (admin)
  app.get("/api/admin/deletions", async (request, reply) => {
    if (!requireAdminAuth(request, reply)) return;
    try {
      return reply.send((await readDeletionLog(minio)).reverse());
    } catch (err) {
      request.log.error(err, "Failed to read the deletion log");
      return reply.code(500).send({ error: "Kunde inte läsa raderingsloggen" });
    }
  });

  // GET /api/admin/preflight — Same checks as `npm run preflight`, from the admin view
  app.get("/api/admin/preflight", async (request, reply) => {
    if (!requireAdminAuth(request, reply)) return;

    const checks = await runPreflight(minio);
    return reply.send({ status: overallStatus(checks), checks });
  });

  // GET /api/admin/platform — What removing the whole installation would remove
  app.get("/api/admin/platform", async (request, reply) => {
    if (!requireAdminAuth(request, reply)) return;
    try {
      const p = await plan();
      if (typeof p === "string") return reply.send({ removable: false, reason: p });
      return reply.send({ removable: true, club: p.club, app: p.app.name, store: p.store, storage: p.storage, restreamer: p.restreamer });
    } catch (err) {
      request.log.error(err, "teardown plan failed");
      return reply.send({ removable: false, reason: "Kunde inte nå Open Source Cloud. Försök igen om en stund." });
    }
  });

  // POST /api/admin/platform/delete — Remove the whole installation, recordings included.
  // The body must name the club's short name, typed by the admin.
  app.post<{ Body: { confirm?: string } }>("/api/admin/platform/delete", async (request, reply) => {
    if (!requireAdminAuth(request, reply)) return;
    const p = await plan().catch(() => "Kunde inte nå Open Source Cloud. Försök igen om en stund.");
    if (typeof p === "string") return reply.code(409).send({ error: p });
    if (request.body?.confirm !== p.club) return reply.code(400).send({ error: `Skriv ${p.club} för att bekräfta.` });

    request.log.warn({ club: p.club }, "removing the whole installation on the admin's request");
    // While storage still knows who we are to the central
    if (config.SPORTALONG_URL) await viewerApp().central.withdraw();
    const removed = await removeData(p, minio);
    removed.push({ what: `Webbplatsen och servern (${p.app.name})`, ok: true, detail: "tas bort nu" });
    removed.push({ what: `Adressen ${p.domain}`, ok: true, detail: "frigörs nu" });
    removed.push({ what: "Courtsides åtkomst till ert OSC-konto", ok: true, detail: "återkallas nu" });
    reply.send({ club: p.club, removed });
    // After the answer is on its way: removing the app ends this process.
    setTimeout(() => void removeSelf(p, request.log), 1000);
  });

  // GET /api/admin/update — Which release this runs, and whether a newer one is out
  app.get("/api/admin/update", async (request, reply) => {
    if (!requireAdminAuth(request, reply)) return;
    return reply.header("Cache-Control", "no-cache").send(await updateInfo());
  });

  // POST /api/admin/update — Rebuild from the newest release (site down a few minutes)
  app.post("/api/admin/update", async (request, reply) => {
    if (!requireAdminAuth(request, reply)) return;
    try {
      const version = await startUpdate(oscManager.getActiveStreamCount());
      request.log.info({ version }, "update started from the admin view");
      return reply.code(202).send({ version });
    } catch (err) {
      if (err instanceof NotNow) return reply.code(409).send({ error: err.message });
      request.log.error(err, "update failed");
      return reply.code(502).send({ error: "Uppdateringen kunde inte startas. Försök igen om en stund." });
    }
  });

  // GET /api/admin/verify — Check if admin token is still valid
  app.get("/api/admin/verify", async (request, reply) => {
    if (!requireAdminAuth(request, reply)) return;
    return reply.send({ ok: true });
  });
}
