import type { FastifyInstance, FastifyReply } from "fastify";
import { requireAdminAuth } from "../auth.js";
import { defaultAwayTeam, defaultHomeTeam } from "../club-config.js";
import {
  GRAPHIC_VERSION, THEMES, GraphicError, checkedDate, checkedTheme, firstGraphics, resolveGraphics, savedGraphics,
} from "../graphics.js";
import { CLUB_TIME_ZONE, type Match } from "../matches.js";
import { collectors, graphicsSettings, matches, minio, streamMeta, teams } from "../state.js";

export function graphicsErrorReply(reply: FastifyReply, err: unknown) {
  if (err instanceof GraphicError) return reply.code(err.status).send({ error: err.code, message: err.message });
  throw err;
}

async function checkTeam(id: string): Promise<void> {
  if (!(await teams.get(id))) throw new GraphicError("team_not_found", "Laget finns inte.", 404);
}

async function findMatch(id: string): Promise<Match> {
  const match = await matches.get(id);
  if (!match) throw new GraphicError("match_not_found", "Matchen finns inte.", 404);
  return match;
}

function objectBody(body: unknown): Record<string, unknown> {
  if (body && typeof body === "object" && !Array.isArray(body)) return body as Record<string, unknown>;
  throw new GraphicError("invalid_input", "Ange giltiga grafikinställningar.");
}

async function lockedGraphics(matchId: string) {
  const vods = (await minio.readVodIndex()).filter((r) => r.matchId === matchId);
  const active = [...streamMeta].filter(([, r]) => r.matchId === matchId);
  return firstGraphics([...vods, ...active.map(([, r]) => r)]) ?? savedGraphics();
}

function liveCollector(id: string) {
  const meta = streamMeta.get(id);
  const collector = collectors.get(id);
  if (!meta || meta.stoppedAt || meta.pausedAt || !collector?.isRunning()) return;
  return meta.wasLive || collector.hasSegments() ? collector : undefined;
}

export default async function graphicsRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("onRequest", async (request, reply) => { requireAdminAuth(request, reply); });
  app.setErrorHandler((err, _request, reply) => graphicsErrorReply(reply, err));

  app.get("/api/admin/graphics", async (_request, reply) => {
    const [settings, allTeams, allMatches] = await Promise.all([graphicsSettings.read(), teams.list(), matches.list()]);
    const teamOptions = allTeams.map(({ id, name, own }) => ({ id, name, own }));
    const matchOptions = allMatches.map(({ id, date, time, ownTeam, opponent, status }) => ({
      id, date, time, status,
      ownTeam: { id: ownTeam.id, name: ownTeam.name },
      opponent: { id: opponent.id, name: opponent.name },
    }));
    const streams = [...streamMeta].flatMap(([id, meta]) => liveCollector(id)
      ? [{ id, own: meta.homeTeam || defaultHomeTeam, opponent: meta.awayTeam || defaultAwayTeam, cameraControlled: meta.graphics?.cameraControlled === true }]
      : []);
    return reply.header("Cache-Control", "no-store").send({
      themes: THEMES, version: GRAPHIC_VERSION, timezone: CLUB_TIME_ZONE,
      settings: { ...settings, periodCard: settings.periodCard === true, layout: settings.layout === "right" ? "right" : "corner" },
      teams: teamOptions, matches: matchOptions,
      streams,
    });
  });

  app.put("/api/admin/graphics/period-card", async (request) => {
    const { enabled } = objectBody(request.body);
    if (typeof enabled !== "boolean") {
      throw new GraphicError("invalid_input", "Ange om resultatskylten ska visas vid periodstart.");
    }
    await graphicsSettings.setPeriodCard(enabled);
    return { enabled };
  });

  app.put("/api/admin/graphics/layout", async (request) => {
    const { layout } = objectBody(request.body);
    if (layout !== "corner" && layout !== "right") {
      throw new GraphicError("invalid_input", "Välj hörngrafik eller stående högerpanel.");
    }
    await graphicsSettings.setLayout(layout);
    return { layout };
  });

  app.post<{ Params: { id: string } }>("/api/admin/graphics/streams/:id/card", async (request) => {
    const { id } = request.params;
    const collector = liveCollector(id);
    if (streamMeta.get(id)?.graphics?.cameraControlled === true) {
      throw new GraphicError("camera_controlled", "Fotografen styr grafiken för den här matchen.", 409);
    }
    if (!collector) throw new GraphicError("stream_not_live", "Välj en pågående livesändning.", 409);
    const file = await collector.markLatestCard().catch((err) => {
      request.log.error(err, "Could not save the result card");
      throw new GraphicError("card_save_failed", "Kunde inte spara resultatskylten. Försök igen.", 503);
    });
    if (!file) throw new GraphicError("score_unavailable", "Det finns inga aktuella poäng för båda lagen i sändningen.", 409);
    return { file };
  });

  for (const scope of ["club", "teams/:id"]) {
    const prefix = `/api/admin/graphics/${scope}`;
    type Params = { id?: string; ruleId: string };
    const check = (id?: string) => () => id ? checkTeam(id) : Promise.resolve();

    app.put<{ Params: Params }>(`${prefix}/default`, async (request) => {
      const { id } = request.params;
      const { theme } = objectBody(request.body);
      return { theme: await graphicsSettings.setDefault(id ?? null, theme, check(id)) };
    });

    app.post<{ Params: Params }>(`${prefix}/intervals`, async (request, reply) => {
      const { id } = request.params;
      const rule = await graphicsSettings.setInterval(id ?? null, objectBody(request.body), check(id));
      return reply.code(201).send(rule);
    });

    app.put<{ Params: Params }>(`${prefix}/intervals/:ruleId`, async (request) => {
      const { id, ruleId } = request.params;
      return graphicsSettings.setInterval(id ?? null, objectBody(request.body), check(id), ruleId);
    });

    app.delete<{ Params: Params }>(`${prefix}/intervals/:ruleId`, async (request, reply) => {
      const { id, ruleId } = request.params;
      await graphicsSettings.removeInterval(id ?? null, ruleId, check(id));
      return reply.code(204).send();
    });
  }

  app.put<{ Params: { id: string } }>("/api/admin/graphics/matches/:id", async (request) => {
    const { id } = request.params;
    const { theme } = objectBody(request.body);
    return {
      theme: await graphicsSettings.setMatchTheme(id, theme, async () => {
        if ((await findMatch(id)).status !== "planned") {
          throw new GraphicError("match_locked", "Matchens grafik är låst sedan matchstart.", 409);
        }
      }),
    };
  });

  app.post("/api/admin/graphics/preview", async (request, reply) => {
    const input = objectBody(request.body);
    if (input.matchId !== undefined && (typeof input.matchId !== "string" || !input.matchId)) {
      throw new GraphicError("invalid_input", "Välj en match i listan.");
    }
    if (input.teamId !== undefined && input.teamId !== null) {
      if (typeof input.teamId !== "string") throw new GraphicError("invalid_input", "Välj ett lag i listan.");
      await checkTeam(input.teamId);
    }
    const date = input.date === undefined ? undefined : checkedDate(input.date);
    const matchTheme = input.theme === undefined ? undefined : checkedTheme(input.theme);
    const defaultTheme = input.defaultTheme === undefined ? undefined : checkedTheme(input.defaultTheme);
    const match = input.matchId ? await findMatch(input.matchId) : null;
    reply.header("Cache-Control", "no-store");
    if (match && match.status !== "planned") {
      return { ...await lockedGraphics(match.id), source: "locked", date: match.date, locked: true };
    }
    const teamId = input.teamId !== undefined ? input.teamId : match && await matches.graphicsTeamId(match.id);
    const at = new Date();
    // Keep date-only input in local calendar form, without a UTC conversion.
    const context = { match: date ? { id: match?.id ?? "", date } : match, teamId, at, matchTheme };
    let settings = await graphicsSettings.read();
    if (defaultTheme !== undefined) {
      if (teamId) {
        const owner = { intervals: settings.teams[teamId]?.intervals ?? [], theme: defaultTheme };
        settings = { ...settings, teams: { ...settings.teams, [teamId]: owner } };
      } else {
        settings = { ...settings, club: { ...settings.club, theme: defaultTheme } };
      }
    }
    return { ...resolveGraphics(settings, context), locked: false };
  });
}
