/**
 * Team registry routes (ABL-047) — see teams.ts.
 *
 * The list is viewer data, like the recordings it labels: it needs the viewer
 * code, a paired camera (the app picks the opponent from it) or an admin. The
 * logos are public, like the club logo: they show no people, and a shared
 * match image (ABL-050) must be able to show them to anyone.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { config } from "../config.js";
import { isValidAdminToken, requireAdminAuth, requireViewerOrBroadcasterAuth } from "../auth.js";
import { sponsors, teams } from "../state.js";
import { TeamError, teamLogoPass, type TeamInput } from "../teams.js";
import { hiddenFrom } from "../viewer-app/sight.js";
import { viewerApp } from "../viewer-app/viewer-app.js";

/** Answer a refused change with its message; anything else is a server error. */
function refuse(reply: FastifyReply, err: unknown) {
  if (err instanceof TeamError) {
    return reply.code(err.status).send({ error: err.message, ...(err.teamId && { teamId: err.teamId }) });
  }
  throw err;
}

/** Its invitations and pictures go with a team that is no more. Best effort: without the team they open nothing. */
async function goneFromViewerApp(request: FastifyRequest, teamId: string): Promise<void> {
  if (!config.SPORTALONG_URL) return;
  await viewerApp().teamGone(teamId).catch((err) => request.log.error(err, `Could not clear team ${teamId} from the viewer app`));
}

/** What a team has chosen cannot change while it is on air, and merging two that have chosen differently does that. */
async function refuseMergeOnAir(ids: string[]): Promise<void> {
  const access = await Promise.all(ids.map(async (id) => (await teams.viewerSettings(id))?.viewerAccess));
  if (access[0] === access[1]) return;
  for (const id of ids) {
    if (await viewerApp().isOnAir(id)) throw new TeamError("Ett av lagen sänder nu, och de har olika val för vem som får se. Slå ihop dem när sändningen är slut.", 409);
  }
}

export default async function teamRoutes(app: FastifyInstance): Promise<void> {
  // GET /api/teams — every team, own teams first
  app.get("/api/teams", async (request, reply) => {
    const adminToken = request.headers["x-admin-token"];
    const isAdmin = typeof adminToken === "string" && isValidAdminToken(adminToken);
    if (!isAdmin && !(await requireViewerOrBroadcasterAuth(request, reply))) return;
    const hidden = await hiddenFrom(request);
    return reply.header("Cache-Control", "no-cache").send((await teams.list()).filter((t) => !hidden.team(t.id)));
  });

  // GET /api/teams/:id/logo — public; the URL carries a version, so it can be cached hard
  // … but not a private team's: its address, which only those who see the team get, carries a pass
  app.get<{ Params: { id: string }; Querystring: { k?: string } }>("/api/teams/:id/logo", async (request, reply) => {
    const { id } = request.params;
    const isPrivate = !!(await teams.viewerSettings(id).catch(() => null))?.viewerAccess;
    if (isPrivate && request.query.k !== teamLogoPass(id) && (await hiddenFrom(request)).team(id)) {
      return reply.code(404).send({ error: "no_logo" });
    }
    const logo = await teams.logo(id);
    if (!logo) return reply.code(404).send({ error: "no_logo" });
    return reply
      .header("Content-Type", logo.type)
      .header("Cache-Control", isPrivate ? "private, no-cache" : "public, max-age=31536000, immutable")
      .send(logo.bytes);
  });

  // POST /api/admin/teams — add a team
  app.post<{ Body: TeamInput }>("/api/admin/teams", async (request, reply) => {
    if (!requireAdminAuth(request, reply)) return;
    try {
      return reply.code(201).send(await teams.create(request.body || {}));
    } catch (err) {
      return refuse(reply, err);
    }
  });

  // PUT /api/admin/teams/:id — name, short name, colour, own; fields left out stay
  app.put<{ Params: { id: string }; Body: TeamInput }>("/api/admin/teams/:id", async (request, reply) => {
    if (!requireAdminAuth(request, reply)) return;
    try {
      return reply.send(await teams.update(request.params.id, request.body || {}, (id) => viewerApp().isOnAir(id)));
    } catch (err) {
      return refuse(reply, err);
    }
  });

  // DELETE /api/admin/teams/:id — the team and its logo; recordings keep the name
  app.delete<{ Params: { id: string } }>("/api/admin/teams/:id", async (request, reply) => {
    if (!requireAdminAuth(request, reply)) return;
    try {
      await teams.remove(request.params.id);
      // Its sponsors no longer apply to it (#127).
      await sponsors.teamRemoved(request.params.id);
      await goneFromViewerApp(request, request.params.id);
      return reply.code(204).send();
    } catch (err) {
      return refuse(reply, err);
    }
  });

  // PUT /api/admin/teams/:id/logo — a data URL, resized by the admin view first
  app.put<{ Params: { id: string }; Body: { dataUrl?: string } }>(
    "/api/admin/teams/:id/logo",
    { bodyLimit: 2 * 1024 * 1024 },
    async (request, reply) => {
      if (!requireAdminAuth(request, reply)) return;
      try {
        return reply.send(await teams.setLogo(request.params.id, request.body?.dataUrl ?? ""));
      } catch (err) {
        return refuse(reply, err);
      }
    },
  );

  // DELETE /api/admin/teams/:id/logo — back to the short name on the team colour
  app.delete<{ Params: { id: string } }>("/api/admin/teams/:id/logo", async (request, reply) => {
    if (!requireAdminAuth(request, reply)) return;
    try {
      return reply.send(await teams.removeLogo(request.params.id));
    } catch (err) {
      return refuse(reply, err);
    }
  });

  // POST /api/admin/teams/:id/merge — fold the team { from } into this one
  app.post<{ Params: { id: string }; Body: { from?: string } }>("/api/admin/teams/:id/merge", async (request, reply) => {
    if (!requireAdminAuth(request, reply)) return;
    try {
      const from = String(request.body?.from ?? "");
      await refuseMergeOnAir([request.params.id, from]);
      const kept = await teams.merge(request.params.id, from);
      // The merged team's sponsors follow it to the team that stayed (#127).
      await sponsors.teamMerged(from, kept.id);
      await goneFromViewerApp(request, from);
      return reply.send(kept);
    } catch (err) {
      return refuse(reply, err);
    }
  });
}
