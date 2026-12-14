/**
 * Local recordings from the cameras (docs/local-recording.md, section 3).
 *
 * A phone that filmed a match sends its manifest, uploads the pieces straight
 * to storage with addresses from here, and asks for the replay to be made. The
 * video itself never passes through the API. Only the camera that first sent a
 * recording may touch it; see recordings.ts for that and everything else.
 */
import crypto from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { broadcasterOf, requireAdminAuth, requireBroadcasterAuth } from "../auth.js";
import { recordings } from "../state.js";
import { isRecordingId, ManifestError, parseManifest } from "../recording-manifest.js";
import { MAX_URLS, RecordingError } from "../recordings.js";

/** A manifest of MAX_PIECES pieces and a long match's events is well under this. */
const MANIFEST_LIMIT = 2 * 1024 * 1024;

/** Counted per camera: behind the platform's proxies, everyone has the same address. */
function cameraKey(request: FastifyRequest): string {
  const token = request.headers["x-device-token"];
  if (typeof token !== "string" || !token) return `ip:${request.ip}`;
  return `d:${crypto.createHash("sha256").update(token).digest("hex").slice(0, 16)}`;
}
const perMinute = (max: number) => ({ rateLimit: { max, timeWindow: "1 minute", keyGenerator: cameraKey } });

export default async function recordingRoutes(app: FastifyInstance): Promise<void> {
  /** Answer a refusal as what it is, and anything else as a fault that may pass. */
  const refuse = (request: FastifyRequest, reply: FastifyReply, err: unknown) => {
    if (err instanceof ManifestError) return reply.code(400).send({ error: "invalid_manifest", message: err.message });
    if (err instanceof RecordingError) return reply.code(err.status).send({ error: err.code, message: err.message });
    request.log.error(err, "A local recording's request failed");
    return reply.code(500).send({ error: "recording_failed", message: "Något gick fel på servern. Försök igen om en stund." });
  };
  const idOf = (request: FastifyRequest<{ Params: { id: string } }>) => {
    if (!isRecordingId(request.params.id)) throw new RecordingError(400, "invalid_id", "Ogiltigt id.");
    return request.params.id;
  };

  // POST /api/recordings — the manifest. Again at any time, and with final: true when the match is over.
  app.post<{ Body: unknown }>("/api/recordings", { bodyLimit: MANIFEST_LIMIT, config: perMinute(60) }, async (request, reply) => {
    if (!(await requireBroadcasterAuth(request, reply))) return;
    try {
      return reply.send(await recordings.submit(await broadcasterOf(request), parseManifest(request.body)));
    } catch (err) {
      return refuse(request, reply, err);
    }
  });

  // GET /api/recordings/:id — how far it has come, and which files are missing
  app.get<{ Params: { id: string } }>("/api/recordings/:id", { config: perMinute(120) }, async (request, reply) => {
    if (!(await requireBroadcasterAuth(request, reply))) return;
    try {
      return reply.header("Cache-Control", "no-store").send(await recordings.status(await broadcasterOf(request), idOf(request)));
    } catch (err) {
      return refuse(request, reply, err);
    }
  });

  // POST /api/recordings/:id/upload-urls — addresses to PUT files to, at most 200 at a time
  app.post<{ Params: { id: string }; Body: { files?: unknown } | undefined }>(
    "/api/recordings/:id/upload-urls",
    { bodyLimit: 64 * 1024, config: perMinute(120) },
    async (request, reply) => {
      if (!(await requireBroadcasterAuth(request, reply))) return;
      try {
        const id = idOf(request);
        const files = request.body?.files;
        if (!Array.isArray(files) || files.length === 0 || files.length > MAX_URLS || !files.every((f): f is string => typeof f === "string")) {
          throw new RecordingError(400, "invalid_files", `Ange 1–${MAX_URLS} filer.`);
        }
        return reply.header("Cache-Control", "no-store").send(await recordings.uploadUrls(await broadcasterOf(request), id, files));
      } catch (err) {
        return refuse(request, reply, err);
      }
    },
  );

  // POST /api/recordings/:id/complete — { scope: "clips" | "all" }: the files are up, make something of them
  app.post<{ Params: { id: string }; Body: { scope?: unknown } | undefined }>(
    "/api/recordings/:id/complete",
    { bodyLimit: 1024, config: perMinute(60) },
    async (request, reply) => {
      if (!(await requireBroadcasterAuth(request, reply))) return;
      try {
        const id = idOf(request);
        const scope = request.body?.scope;
        if (scope !== "clips" && scope !== "all") throw new RecordingError(400, "invalid_scope", "Ange clips eller all.");
        const { accepted, status } = await recordings.complete(await broadcasterOf(request), id, scope);
        return reply.code(accepted ? 202 : 409).send(status);
      } catch (err) {
        return refuse(request, reply, err);
      }
    },
  );

  // GET /api/admin/recordings — the cameras' uploads and how far they have come (admin)
  app.get("/api/admin/recordings", async (request, reply) => {
    if (!requireAdminAuth(request, reply)) return;
    try {
      return reply.header("Cache-Control", "no-store").send(await recordings.list());
    } catch (err) {
      return refuse(request, reply, err);
    }
  });
}
