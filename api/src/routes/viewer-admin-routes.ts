/**
 * The club's own side of the viewer app (contract section 5), under
 * /api/viewer-admin: who may watch, invitations, texts and pictures. An admin
 * reaches everything, a team's leader only their own teams, and another team
 * answers a leader as if it did not exist.
 */
import crypto from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { requireAdminAuth } from "../auth.js";
import { config } from "../config.js";
import { clubDate, MatchError } from "../matches.js";
import { matches, minio, streamMeta, teams } from "../state.js";
import { saveStreamMetaSoon } from "../stream-meta-store.js";
import { TeamError, type Team, type ViewerSharing } from "../teams.js";
import { CoverError, isPublished, libraryImage, libraryItems } from "../viewer-app/covers.js";
import { createLeaderToken, invitationLink, leaderCodeHash, leaderOf, makeLeaderCode } from "../viewer-app/keys.js";
import type { About, CoverChoice, Invitation, Leader, StoredCover } from "../viewer-app/store.js";
import { decide, decidedBy, type Decided } from "../viewer-app/sharing.js";
import { isActive, viewerApp } from "../viewer-app/viewer-app.js";

const HOUR_MS = 60 * 60 * 1000;
const MAX_INVITATION_MS = 366 * 24 * HOUR_MS;
const MAX_INVITATIONS = 50;
const MAX_LEADERS = 200;

/** An 8 MB picture as base64, with room for the rest. */
const COVER_BODY = 12 * 1024 * 1024;

/** A code that is nobody's cannot use up a leader's turns. */
function loginKey(request: FastifyRequest): string {
  const code = (request.body as { code?: unknown } | undefined)?.code;
  return `leader ${crypto.createHash("sha256").update(typeof code === "string" ? code : "").digest("hex")}`;
}

/** A refused request, with the text for the club's page. */
class Refused extends Error {
  constructor(readonly statusCode: number, message: string) {
    super(message);
  }
}
const missing = (what: string) => new Refused(404, `${what} finns inte.`);

type Who = { role: "admin"; name: "admin"; teamIds: null } | { role: "leader"; name: string; teamIds: string[] };

const askers = new WeakMap<FastifyRequest, Who>();
const who = (request: FastifyRequest) => askers.get(request)!;
const reaches = (request: FastifyRequest, teamId: string | undefined) => {
  const { teamIds } = who(request);
  return teamIds === null || (!!teamId && teamIds.includes(teamId));
};

/** One of the club's own teams that the request may touch. */
async function ownTeam(request: FastifyRequest, id: string): Promise<Team> {
  const team = reaches(request, id) ? await teams.get(id) : null;
  if (!team?.own) throw missing("Laget");
  return team;
}

function adminOnly(request: FastifyRequest): void {
  if (who(request).role !== "admin") throw new Refused(403, "Det här kan bara klubbens administratör göra.");
}

/** Note a decision. It has been made by then, so a failure here does not undo it. */
async function note(request: FastifyRequest, entry: { action: string; teamId?: string; matchId?: string; from?: string | null; to?: string | null }): Promise<void> {
  await viewerApp().store.log({ by: who(request).name, ...entry })
    .catch((err) => request.log.error(err, `Could not write ${entry.action} to the viewer app's log`));
}

function sharingFrom(body: unknown): ViewerSharing | null {
  const value = (body as { viewerSharing?: unknown } | null | undefined)?.viewerSharing;
  if (value === null || value === "allowed" || value === "denied") return value;
  throw new Refused(400, "Välj om matchen får visas.");
}

function textFrom(value: unknown, what: string, max: number): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new Refused(400, `${what} går inte att läsa.`);
  const text = value.trim();
  if (text.length > max) throw new Refused(400, `${what} får vara högst ${max} tecken.`);
  return text || undefined;
}

function aboutFrom(body: unknown): About {
  const b = (body ?? {}) as Record<string, unknown>;
  const d = (b.description ?? {}) as Record<string, unknown>;
  const sv = textFrom(d.sv, "Beskrivningen", 600);
  const en = textFrom(d.en, "Den engelska beskrivningen", 600);
  const contact = textFrom(b.contact, "Kontakten", 120);
  const venue = textFrom(b.venue, "Hallen", 80);
  const website = textFrom(b.website, "Webbadressen", 200);
  const detail = textFrom(b.detail, "Lagraden", 40);
  if (website) {
    let protocol = "";
    try { protocol = new URL(website).protocol; } catch { /* refused below */ }
    if (protocol !== "https:" && protocol !== "http:") throw new Refused(400, "Webbadressen ska börja med https://.");
  }
  return {
    ...((sv || en) && { description: { ...(sv && { sv }), ...(en && { en }) } }),
    ...(contact && { contact }), ...(venue && { venue }), ...(website && { website }), ...(detail && { detail }),
  };
}

function timeFrom(value: unknown): number {
  const at = typeof value === "string" && /^\d{4}-\d{2}-\d{2}T/.test(value) ? Date.parse(value) : NaN;
  if (Number.isNaN(at)) throw new Refused(400, "Ange en giltig sluttid.");
  return at;
}

/** When a picture stops being shown. Undefined for never. */
function coverEnd(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  const at = timeFrom(value);
  if (at <= Date.now()) throw new Refused(400, "Slutdagen har redan varit.");
  return new Date(at).toISOString();
}

function focusFrom(value: unknown): number {
  if (typeof value !== "number" || !(value >= 0 && value <= 1)) throw new Refused(400, "Bildens mittpunkt går inte att läsa.");
  return value;
}

function presentInvitation(i: Invitation, installationId: string) {
  const { teamId: _teamId, ...rest } = i;
  const active = isActive(i);
  return {
    ...rest,
    status: i.revokedAt ? "revoked" : active ? "active" : "expired",
    ...(active && { link: invitationLink(installationId, i.id) }),
  };
}

const presentLeader = ({ id, name, teamIds, createdAt }: Leader) => ({ id, name, teamIds, createdAt });

const presentCover = ({ id, matchId, createdAt, createdBy, publishedAt, expiresAt, focusX, focusY }: StoredCover) =>
  ({ id, createdAt, createdBy, published: !!publishedAt, focusX, focusY, ...(matchId && { matchId }), ...(publishedAt && { publishedAt }), ...(expiresAt && { expiresAt }) });

const nameOf = (choice: CoverChoice | undefined | null) =>
  !choice ? null : choice.kind === "image" ? `image ${choice.coverId}` : choice.kind === "library" ? `library ${choice.libraryId}` : "badge";

const sendPicture = (reply: FastifyReply, picture: Buffer) =>
  reply.type("image/jpeg").header("X-Content-Type-Options", "nosniff").send(picture);

export default async function viewerAdminRoutes(app: FastifyInstance): Promise<void> {
  // Before the body is read: a stranger does not get to send a picture
  app.addHook("onRequest", async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    if (!config.SPORTALONG_URL) return reply.code(404).send({ error: "not_found" });
    if (request.routeOptions.url?.endsWith("/login")) return;
    const token = request.headers["x-leader-token"];
    if (typeof token === "string" && token) {
      const leader = leaderOf(token, await viewerApp().store.leaders.read());
      if (!leader) return reply.code(401).send({ error: "leader_auth", message: "Logga in med din ledarkod igen." });
      askers.set(request, { role: "leader", name: leader.name, teamIds: leader.teamIds });
      return;
    }
    if (!requireAdminAuth(request, reply)) return reply;
    askers.set(request, { role: "admin", name: "admin", teamIds: null });
  });

  app.setErrorHandler((err: Error & { statusCode?: number }, request, reply) => {
    if (err instanceof Refused) return reply.code(err.statusCode).send({ error: "refused", message: err.message });
    if (err instanceof TeamError || err instanceof MatchError || err instanceof CoverError) {
      return reply.code(err.status).send({ error: "refused", message: err.message });
    }
    const status = err.statusCode ?? 500;
    if (status === 413) return reply.code(413).send({ error: "too_large", message: "Bilden är för stor. Den får vara högst 8 MB." });
    if (status === 429) return reply.code(429).send({ error: "too_many", message: "För många försök. Vänta en minut och försök igen." });
    if (status < 500) return reply.code(status).send({ error: "bad_request", message: "Det som skickades gick inte att läsa." });
    request.log.error(err, "The viewer app's club side failed");
    return reply.code(500).send({ error: "failed", message: "Det gick inte just nu. Försök igen om en stund." });
  });

  // --- The club ---

  app.get("/status", async (request, reply) => {
    const viewer = viewerApp();
    const [{ id, invitationModel }, all, invitations] = await Promise.all([
      viewer.store.installation(), teams.list(), viewer.store.invitations.read(),
    ]);
    const mine = all.filter((t) => t.own && reaches(request, t.id));
    return reply.send({
      enabled: true,
      installationId: id,
      central: viewer.central.view(),
      invitationModel,
      role: who(request).role,
      teams: await Promise.all(mine.map(async (t) => {
        const page = await viewer.store.page(t.id);
        return {
          id: t.id,
          name: t.name,
          shortName: t.shortName,
          color: t.color,
          logoUrl: t.logoUrl,
          viewerAccess: (await teams.viewerSettings(t.id))?.viewerAccess ?? null,
          about: page.about ?? null,
          activeInvitations: invitations.filter((i) => i.teamId === t.id && isActive(i)).length,
          onAir: await viewer.isOnAir(t.id),
          cover: page.choice ?? null,
        };
      })),
    });
  });

  app.put<{ Body: { invitationModel?: unknown } | undefined }>("/settings", async (request, reply) => {
    adminOnly(request);
    const model = request.body?.invitationModel;
    if (model !== "guest" && model !== "account" && model !== "off") throw new Refused(400, "Välj hur inbjudningar ska fungera.");
    const { store } = viewerApp();
    const before = (await store.installation()).invitationModel;
    await store.setInvitationModel(model);
    await note(request, { action: "settings", from: before, to: model });
    return reply.send({ invitationModel: model });
  });

  // --- Leaders ---

  app.get("/leaders", async (request, reply) => {
    adminOnly(request);
    return reply.send((await viewerApp().store.leaders.read()).map(presentLeader));
  });

  app.post<{ Body: { name?: unknown; teamIds?: unknown } | undefined }>("/leaders", async (request, reply) => {
    adminOnly(request);
    const name = textFrom(request.body?.name, "Namnet", 60);
    if (!name) throw new Refused(400, "Skriv ledarens namn.");
    const ids = request.body?.teamIds;
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > 100) throw new Refused(400, "Välj minst ett lag.");
    const teamIds = [...new Set(ids.map(String))];
    for (const id of teamIds) await ownTeam(request, id);
    const code = makeLeaderCode();
    const leader: Leader = { id: crypto.randomUUID(), name, teamIds, codeHash: leaderCodeHash(code), createdAt: new Date().toISOString() };
    const added = await viewerApp().store.leaders.update((all) =>
      all.length >= MAX_LEADERS ? false : { value: [...all, leader], result: true });
    if (!added) throw new Refused(409, "Det finns redan för många ledare. Ta bort någon först.");
    await note(request, { action: "leader_created", to: name });
    return reply.code(201).send({ leader: presentLeader(leader), code });
  });

  app.delete<{ Params: { id: string } }>("/leaders/:id", async (request, reply) => {
    adminOnly(request);
    const gone = await viewerApp().store.leaders.update((all) => {
      const leader = all.find((l) => l.id === request.params.id);
      return leader ? { value: all.filter((l) => l !== leader), result: leader } : false;
    });
    if (!gone) throw missing("Ledaren");
    await note(request, { action: "leader_removed", from: gone.name });
    return reply.code(204).send();
  });

  // Counted per code, not per address, for the same reason as /join: behind a
  // proxy a stranger could shut out every leader. A code is far too long to guess.
  app.post<{ Body: { code?: unknown } | undefined }>(
    "/login",
    { bodyLimit: 1024, config: { rateLimit: { max: 20, timeWindow: "1 minute", hook: "preHandler", keyGenerator: loginKey } } },
    async (request, reply) => {
      const code = request.body?.code;
      const hash = typeof code === "string" && code.length <= 64 ? leaderCodeHash(code) : null;
      const leader = hash && (await viewerApp().store.leaders.read()).find((l) => l.codeHash === hash);
      if (!leader) throw new Refused(401, "Koden stämmer inte.");
      return reply.send(createLeaderToken(leader));
    },
  );

  // --- A team ---

  app.put<{ Params: { id: string }; Body: { viewerAccess?: unknown } | undefined }>("/teams/:id/access", async (request, reply) => {
    const { id } = await ownTeam(request, request.params.id);
    const access = request.body?.viewerAccess;
    if (access !== "invitation" && access !== "closed") throw new Refused(400, "Välj vilka som får titta.");
    const onAir = () => new Refused(409, "Laget sänder nu. Valet kan ändras när sändningen är slut.");
    const viewer = viewerApp();
    const before = (await teams.viewerSettings(id))?.viewerAccess;
    if (before !== access) {
      if (await viewer.isOnAir(id)) throw onAir();
      await teams.setViewerAccess(id, access);
      // A broadcast that started meanwhile was decided by what was chosen before
      if (await viewer.isOnAir(id)) {
        await teams.setViewerAccess(id, before);
        throw onAir();
      }
      await note(request, { action: "access", teamId: id, from: before ?? null, to: access });
    }
    return reply.send({ viewerAccess: access });
  });

  app.put<{ Params: { id: string } }>("/teams/:id/about", async (request, reply) => {
    const { id } = await ownTeam(request, request.params.id);
    const about = aboutFrom(request.body);
    const isEmpty = Object.keys(about).length === 0;
    await viewerApp().store.updatePage(id, ({ about: _before, ...page }) => (isEmpty ? page : { ...page, about }));
    await note(request, { action: "about", teamId: id });
    return reply.send({ about: isEmpty ? null : about });
  });

  // --- Invitations ---

  app.get<{ Params: { id: string } }>("/teams/:id/invitations", async (request, reply) => {
    const { id } = await ownTeam(request, request.params.id);
    const { store } = viewerApp();
    const installation = await store.installation();
    const all = (await store.invitations.read()).filter((i) => i.teamId === id).reverse();
    return reply.send(all.map((i) => presentInvitation(i, installation.id)));
  });

  app.post<{ Params: { id: string }; Body: { expiresAt?: unknown } | undefined }>("/teams/:id/invitations", async (request, reply) => {
    const { id } = await ownTeam(request, request.params.id);
    const end = timeFrom(request.body?.expiresAt);
    const left = end - Date.now();
    // A minute's grace for a clock that is a little off
    if (left < HOUR_MS - 60_000 || left > MAX_INVITATION_MS + 60_000) {
      throw new Refused(400, "Inbjudan ska gälla i minst en timme och högst 366 dagar.");
    }
    if ((await teams.viewerSettings(id))?.viewerAccess !== "invitation") {
      throw new Refused(409, "Välj först att laget får ses med inbjudan.");
    }
    const { store } = viewerApp();
    const installation = await store.installation();
    const made: Invitation = {
      id: crypto.randomBytes(12).toString("base64url"),
      teamId: id,
      createdAt: new Date().toISOString(),
      createdBy: who(request).name,
      expiresAt: new Date(end).toISOString(),
    };
    const added = await store.invitations.update((all) =>
      all.filter((i) => i.teamId === id && isActive(i)).length >= MAX_INVITATIONS ? false : { value: [...all, made], result: true });
    if (!added) throw new Refused(409, `Laget har redan ${MAX_INVITATIONS} aktiva inbjudningar. Spärra någon först.`);
    await note(request, { action: "invitation_created", teamId: id, to: made.expiresAt });
    return reply.code(201).send(presentInvitation(made, installation.id));
  });

  app.delete<{ Params: { id: string; iid: string } }>("/teams/:id/invitations/:iid", async (request, reply) => {
    const { id } = await ownTeam(request, request.params.id);
    const { invitations } = viewerApp().store;
    const now = (await invitations.read()).find((i) => i.id === request.params.iid && i.teamId === id);
    if (!now) throw missing("Inbjudan");
    if (!now.revokedAt) {
      await invitations.update((all) => ({
        value: all.map((i) => (i.id === now.id ? { ...i, revokedAt: i.revokedAt ?? new Date().toISOString() } : i)),
        result: true,
      }));
      await note(request, { action: "invitation_revoked", teamId: id, from: now.expiresAt });
    }
    return reply.code(204).send();
  });

  // --- Matches ---

  app.get<{ Params: { id: string } }>("/teams/:id/matches", async (request, reply) => {
    const { id } = await ownTeam(request, request.params.id);
    const viewer = viewerApp();
    const [upcoming, onAir, ended] = await Promise.all([
      viewer.teamMatches(id, { from: clubDate() }), viewer.onAirOf(id), viewer.endedMatches(),
    ]);
    const live = onAir.filter(({ streams }) => streams.some(([, m]) => !m.stoppedAt)).map(({ on }) => on);
    const liveKeys = new Set(live.map((m) => m.key));
    const rest = upcoming.filter((m) => !liveKeys.has(m.key) && !ended.has(m.key));
    const approved = viewer.central.approval() === "approved";
    return reply.send(await Promise.all([...live, ...rest].map(async (m) => ({
      id: m.key,
      date: m.match?.date ?? null,
      time: m.match?.time ?? null,
      opponent: m.opponent?.name ?? null,
      opponentTeamId: m.opponent?.id || null,
      opponentSharing: m.opponentSharing ?? null,
      viewerSharing: m.sharing ?? null,
      otherTeamSharing: m.otherSharing ?? null,
      shown: approved && (await viewer.isAllowed(id, m)),
      live: liveKeys.has(m.key),
      coverId: (await viewer.covers.ofMatch(id, m.key))?.id ?? null,
    }))));
  });

  // Between two of the club's own teams each has its own say. `teamId` tells
  // whose it is; without it, that of every team in the match one reaches.
  app.put<{ Params: { id: string }; Body: { viewerSharing?: unknown; teamId?: unknown } | undefined }>("/matches/:id/sharing", async (request, reply) => {
    const { id } = request.params;
    const sharing = sharingFrom(request.body);
    const teamId = request.body?.teamId;
    const isAdmin = who(request).role === "admin";
    /** Those of the match's own teams the decision is made for. */
    const decidingOf = (own: string[]) => own.filter((t) => reaches(request, t) && (teamId === undefined || t === teamId));
    const noteAll = async (deciding: string[], before: Decided, matchId?: string) => {
      for (const team of deciding) await note(request, { action: "match_sharing", teamId: team, ...(matchId && { matchId }), from: decidedBy(before, team) ?? null, to: sharing });
    };

    const [stored] = await matches.withSharing({ ids: new Set([id]) });
    if (stored) {
      const own = [stored.match.ownTeam, stored.match.opponent].filter((t) => t.own && t.id).map((t) => t.id);
      const deciding = decidingOf(own);
      if (deciding.length === 0) throw missing("Matchen");
      const before = { ...stored.decided };
      await matches.setSharing(id, (now) => decide(now, sharing, deciding, own, isAdmin));
      await noteAll(deciding, before, id);
      return reply.send({ viewerSharing: sharing });
    }
    // A broadcast of no match in the schedule
    const own: string[] = [];
    let streams: string[] = [];
    for (const team of (await teams.list()).filter((t) => t.own)) {
      const found = (await viewerApp().onAirOf(team.id)).find(({ on }) => on.key === id);
      if (!found) continue;
      own.push(team.id);
      streams = found.streams.map(([streamId]) => streamId);
    }
    const deciding = decidingOf(own);
    const metas = streams.map((s) => streamMeta.get(s)).filter((m) => m !== undefined);
    if (deciding.length === 0 || metas.length === 0) throw missing("Matchen");
    const before: Decided = { viewerSharing: metas[0].viewerSharing, viewerSharingBy: metas[0].viewerSharingBy };
    for (const meta of metas) {
      const { viewerSharing, viewerSharingBy } = decide(before, sharing, deciding, own, isAdmin);
      Object.assign(meta, { viewerSharing, viewerSharingBy });
    }
    saveStreamMetaSoon(minio, request.log);
    await noteAll(deciding, before);
    return reply.send({ viewerSharing: sharing });
  });

  app.put<{ Params: { teamId: string } }>("/opponents/:teamId/sharing", async (request, reply) => {
    adminOnly(request);
    const { teamId } = request.params;
    const sharing = sharingFrom(request.body);
    const before = await teams.viewerSettings(teamId);
    if (!before) throw missing("Laget");
    await teams.setViewerSharing(teamId, sharing);
    await note(request, { action: "opponent_sharing", teamId, from: before.viewerSharing ?? null, to: sharing });
    return reply.send({ viewerSharing: sharing });
  });

  // --- Pictures ---

  app.get<{ Params: { id: string } }>("/teams/:id/covers", async (request, reply) => {
    const { id } = await ownTeam(request, request.params.id);
    return reply.send(await Promise.all([...((await viewerApp().store.page(id)).covers ?? [])].reverse().map(async (c) => {
      const life = await viewerApp().covers.lifeOf(c);
      if (!life) return presentCover(c);
      const { match, over, removeOn } = life;
      const opponent = match && (match.ownTeam.id === id ? match.opponent : match.ownTeam).name;
      return { ...presentCover(c), matchOver: over, removeOn, match: match && { date: match.date, opponent } };
    })));
  });

  app.post<{ Params: { id: string }; Body: Record<string, unknown> | undefined }>(
    "/teams/:id/covers",
    { bodyLimit: COVER_BODY },
    async (request, reply) => {
      const { id } = await ownTeam(request, request.params.id);
      const { dataUrl, rightsConfirmed, matchId, focusX = 0.5, focusY = 0.5, expiresAt } = request.body ?? {};
      if (rightsConfirmed !== true) throw new Refused(400, "Bekräfta att klubben får använda bilden.");
      const viewer = viewerApp();
      if (matchId !== undefined && matchId !== null) {
        if (typeof matchId !== "string" || (await viewer.teamMatches(id, { ids: new Set([matchId]) })).length === 0) throw missing("Matchen");
      }
      const end = coverEnd(expiresAt);
      const cover = await viewer.covers.add(id, dataUrl, {
        createdBy: who(request).name,
        focusX: focusFrom(focusX),
        focusY: focusFrom(focusY),
        ...(typeof matchId === "string" && { matchId }),
        ...(end && { expiresAt: end }),
      });
      await note(request, { action: "cover_uploaded", teamId: id, ...(cover.matchId && { matchId: cover.matchId }), to: cover.id });
      return reply.code(201).send(presentCover(cover));
    },
  );

  app.patch<{ Params: { id: string; cid: string }; Body: Record<string, unknown> | undefined }>("/teams/:id/covers/:cid", async (request, reply) => {
    const { id } = await ownTeam(request, request.params.id);
    const { cid } = request.params;
    const body = request.body ?? {};
    const { covers, store } = viewerApp();
    const before = (await store.page(id)).covers?.find((c) => c.id === cid);
    if (!before) throw missing("Bilden");
    if (body.published !== undefined && typeof body.published !== "boolean") throw new Refused(400, "Välj om bilden ska visas.");
    const changed = await covers.change(id, cid, {
      ...(body.focusX !== undefined && { focusX: focusFrom(body.focusX) }),
      ...(body.focusY !== undefined && { focusY: focusFrom(body.focusY) }),
      ...("expiresAt" in body && { expiresAt: coverEnd(body.expiresAt) }),
      ...(body.published !== undefined && { publishedAt: body.published ? before.publishedAt ?? new Date().toISOString() : undefined }),
    });
    if (!changed) throw missing("Bilden");
    await note(request, {
      action: "cover_changed", teamId: id, ...(before.matchId && { matchId: before.matchId }),
      from: before.publishedAt ? "published" : "draft", to: changed.publishedAt ? "published" : "draft",
    });
    return reply.send(presentCover(changed));
  });

  app.delete<{ Params: { id: string; cid: string } }>("/teams/:id/covers/:cid", async (request, reply) => {
    const { id } = await ownTeam(request, request.params.id);
    if (!(await viewerApp().covers.remove(id, request.params.cid))) throw missing("Bilden");
    await note(request, { action: "cover_deleted", teamId: id, from: request.params.cid });
    return reply.code(204).send();
  });

  app.get<{ Params: { id: string; cid: string } }>("/teams/:id/covers/:cid/image", async (request, reply) => {
    const { id } = await ownTeam(request, request.params.id);
    const { covers, store } = viewerApp();
    if (!(await store.page(id)).covers?.some((c) => c.id === request.params.cid)) throw missing("Bilden");
    return sendPicture(reply, await covers.image(id, request.params.cid));
  });

  app.put<{ Params: { id: string }; Body: { choice?: unknown } | undefined }>("/teams/:id/cover", async (request, reply) => {
    const { id } = await ownTeam(request, request.params.id);
    const asked = request.body?.choice as { kind?: unknown; coverId?: unknown; libraryId?: unknown } | null | undefined;
    if (asked === undefined) throw new Refused(400, "Välj en bild.");
    const { store } = viewerApp();
    const page = await store.page(id);
    let choice: CoverChoice | null = null;
    if (asked?.kind === "badge") choice = { kind: "badge" };
    else if (asked?.kind === "library") {
      const item = libraryItems().find((l) => l.id === asked.libraryId);
      if (!item) throw missing("Bilden");
      choice = { kind: "library", libraryId: item.id };
    } else if (asked?.kind === "image") {
      const cover = page.covers?.find((c) => c.id === asked.coverId);
      if (!cover) throw missing("Bilden");
      if (cover.matchId) throw new Refused(409, "Bilden hör till en match och kan inte vara lagets.");
      if (!isPublished(cover)) throw new Refused(409, "Publicera bilden först.");
      choice = { kind: "image", coverId: cover.id };
    } else if (asked !== null) throw new Refused(400, "Välj en bild.");
    await store.updatePage(id, ({ choice: _before, ...rest }) => (choice ? { ...rest, choice } : rest));
    await note(request, { action: "cover_choice", teamId: id, from: nameOf(page.choice), to: nameOf(choice) });
    return reply.send({ choice });
  });

  app.get("/library", async (_request, reply) =>
    reply.send(libraryItems().map(({ id, sport, label, description }) => ({ id, sport, label, description }))));

  app.get<{ Params: { id: string } }>("/library/:id/image", async (request, reply) => {
    const picture = await libraryImage(request.params.id);
    if (!picture) throw missing("Bilden");
    return sendPicture(reply, picture);
  });

  // --- What has been decided and said ---

  app.get("/log", async (request, reply) =>
    reply.send((await viewerApp().store.readLog()).filter((e) => reaches(request, e.teamId))));

  app.get("/reports", async (request, reply) =>
    reply.send((await viewerApp().store.reports()).filter((r) => reaches(request, r.teamId))));

  app.delete<{ Params: { id: string } }>("/reports/:id", async (request, reply) => {
    const { store } = viewerApp();
    const report = (await store.reports()).find((r) => r.id === request.params.id);
    if (!report || !reaches(request, report.teamId)) throw missing("Rapporten");
    await store.removeReport(report.id);
    await note(request, { action: "report_deleted", teamId: report.teamId });
    return reply.code(204).send();
  });
}
