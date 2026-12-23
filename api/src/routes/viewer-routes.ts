/**
 * The viewer app's API (contract section 3), under /api/viewer/v1.
 *
 * There only when SPORTALONG_URL is set. Everything but `capabilities` and
 * `join` needs a grant, and it is checked anew on each request, every segment
 * of video included. Nothing about the viewer or the phone is noted or logged:
 * registered with logLevel "warn", as the request log holds the ip address.
 */
import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { config } from "../config.js";
import { teams } from "../state.js";
import { CONTRACT, FEATURES } from "../viewer-app/central.js";
import { libraryImage } from "../viewer-app/covers.js";
import { grantFor } from "../viewer-app/keys.js";
import { REPORT_KINDS } from "../viewer-app/store.js";
import { viewerApp, type Access } from "../viewer-app/viewer-app.js";

type Open = Extract<Access, { ok: true }>;
const MAX_REPORT = 500;

/** The team and invitation of the request's grant. Answers and returns null when it opens nothing. */
async function openTeam(request: FastifyRequest, reply: FastifyReply): Promise<Open | null> {
  const access = await viewerApp().access(request.headers.authorization);
  if (access.ok) return access;
  if (access.reason === "unknown") reply.code(503).send({ error: "access_unknown" });
  else reply.code(401).send({ error: "access_ended" });
  return null;
}

/** An id that is none of ours cannot use up anybody's turns. */
function joinKey(request: FastifyRequest): string {
  const id = (request.body as { invitationId?: unknown } | undefined)?.invitationId;
  return `join ${createHash("sha256").update(typeof id === "string" ? id : "").digest("hex")}`;
}

const notFound = (reply: FastifyReply) => reply.code(404).send({ error: "not_found" });

export default async function viewerRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("onRequest", async (_request, reply) => {
    reply.header("Cache-Control", "no-store");
    if (!config.SPORTALONG_URL) return notFound(reply);
  });

  // What cannot be read is not known. The phone then hides what it shows, and asks again.
  app.setErrorHandler((err: Error & { statusCode?: number }, request, reply) => {
    const status = err.statusCode ?? 500;
    if (status === 429) return reply.code(429).send({ error: "too_many" });
    if (status < 500) return reply.code(status).send({ error: "bad_request" });
    request.log.error({ reason: err.message }, "The viewer app could not be answered");
    return reply.code(503).send({ error: "access_unknown" });
  });

  app.get("/capabilities", async (_request, reply) =>
    reply.send({ contract: CONTRACT, installationId: (await viewerApp().store.installation()).id, features: FEATURES }));

  // Counted per invitation, not per address: behind a proxy everyone may have
  // the same one, and a stranger could then shut out all who are invited. The
  // limit only guards against load, as the secret is 256 bits and cannot be guessed.
  app.post<{ Body: { invitationId?: unknown; secret?: unknown } | undefined }>(
    "/join",
    { bodyLimit: 4096, config: { rateLimit: { max: 300, timeWindow: "1 minute", hook: "preHandler", keyGenerator: joinKey } } },
    async (request, reply) => {
      const { invitationId, secret } = request.body ?? {};
      if (typeof invitationId !== "string" || typeof secret !== "string") return reply.code(403).send({ error: "not_available" });
      const joined = await viewerApp().join(invitationId, secret);
      if (joined.status === "unknown") return reply.code(503).send({ error: "access_unknown" });
      if (joined.status !== "joined") return reply.code(403).send({ error: joined.status });
      return reply.send({
        grant: grantFor(joined.invitation.id),
        team: await viewerApp().teamState(joined.team, joined.invitation),
      });
    },
  );

  app.get("/team", async (request, reply) => {
    const open = await openTeam(request, reply);
    if (!open) return;
    return reply.send(await viewerApp().teamState(open.team, open.invitation));
  });

  app.get<{ Params: { id: string } }>("/broadcasts/:id", async (request, reply) => {
    const open = await openTeam(request, reply);
    if (!open) return;
    const broadcast = await viewerApp().broadcast(open.team, request.params.id);
    if (broadcast === "unknown") return reply.code(503).send({ error: "access_unknown" });
    if (!broadcast) return notFound(reply);
    return reply.send({ ...broadcast, serverTime: new Date().toISOString() });
  });

  app.get<{ Params: { id: string; revision: string; file: string } }>("/broadcasts/:id/live/:revision/:file", async (request, reply) => {
    const open = await openTeam(request, reply);
    if (!open) return;
    const { id, revision, file } = request.params;
    if (file === "index.m3u8") {
      const playlist = await viewerApp().playlist(open.team, id, revision);
      if (!playlist) return notFound(reply);
      return reply.type("application/vnd.apple.mpegurl").send(playlist);
    }
    if (!/^\d+\.ts$/.test(file)) return notFound(reply);
    // A segment Restreamer no longer has is one the player should skip, not a lost connection
    const segment = await viewerApp().segment(open.team, id, revision, file).catch((err: Error) => {
      request.log.warn({ reason: err.message }, "A segment could not be fetched");
      return null;
    });
    if (!segment) return notFound(reply);
    return reply.type("video/mp2t").send(segment);
  });

  app.get("/logo", async (request, reply) => {
    const open = await openTeam(request, reply);
    if (!open) return;
    const logo = await teams.logo(open.team.id);
    if (!logo) return notFound(reply);
    return reply.type(logo.type).header("X-Content-Type-Options", "nosniff").send(logo.bytes);
  });

  app.get<{ Params: { coverId: string } }>("/covers/:coverId", async (request, reply) => {
    const open = await openTeam(request, reply);
    if (!open) return;
    const { coverId } = request.params;
    const viewer = viewerApp();
    let picture = await libraryImage(coverId);
    if (!picture) {
      const cover = ((await viewer.store.page(open.team.id)).covers ?? []).find((c) => c.id === coverId);
      if (!cover || !(await viewer.covers.isShown(cover))) return notFound(reply);
      // A match's picture is seen by those who see the match
      if (cover.matchId) {
        const [match] = await viewer.teamMatches(open.team.id, { ids: new Set([cover.matchId]) });
        if (!match || !(await viewer.isAllowed(open.team.id, match))) return notFound(reply);
      }
      picture = await viewer.covers.image(open.team.id, coverId);
    }
    return reply.type("image/jpeg").header("X-Content-Type-Options", "nosniff").send(picture);
  });

  app.post<{ Body: { kind?: unknown; message?: unknown; broadcastId?: unknown } | undefined }>(
    "/report",
    {
      bodyLimit: 8192,
      config: {
        rateLimit: {
          max: 30,
          timeWindow: "1 minute",
          keyGenerator: (request: FastifyRequest) => `report ${createHash("sha256").update(request.headers.authorization ?? request.ip).digest("hex")}`,
        },
      },
    },
    async (request, reply) => {
      const open = await openTeam(request, reply);
      if (!open) return;
      const { kind, message, broadcastId } = request.body ?? {};
      const known = REPORT_KINDS.find((k) => k === kind);
      if (!known || (message != null && (typeof message !== "string" || message.length > MAX_REPORT))) {
        return reply.code(400).send({ error: "bad_request" });
      }
      const matchId = typeof broadcastId === "string" ? await viewerApp().matchIdOf(open.team, broadcastId) : undefined;
      const said = typeof message === "string" ? message.trim() : "";
      await viewerApp().store.addReport({ teamId: open.team.id, kind: known, ...(said && { message: said }), ...(matchId && { matchId }) });
      return reply.code(204).send();
    },
  );

  // Anything else here too, so that not even a wrong address is logged with who asked for it
  app.all("/*", async (_request, reply) => notFound(reply));
}
