/**
 * Broadcast state routes: public status for website viewers,
 * manual control for iOS app operators.
 */
import type { FastifyInstance } from "fastify";
import { broadcasterOf, requireBroadcasterAuth } from "../auth.js";
import { getBroadcastState, reportStatus, streamStartedBy, VALID_STATUSES } from "../broadcast-state.js";
import type { BroadcastStatus } from "../broadcast-state.js";
import { matches, streamMeta } from "../state.js";
import { isRecordingId } from "../recording-manifest.js";
import { clubDate, isMatchDate, matchTitle } from "../matches.js";
import { defaultAwayTeam, defaultHomeTeam } from "../club-config.js";
import { decided, isPrivateToFilm, TRY_AGAIN } from "../viewer-app/privacy.js";
import { hiddenFrom } from "../viewer-app/sight.js";

export default async function broadcastRoutes(app: FastifyInstance): Promise<void> {
  // GET /api/broadcast — Public (no auth), the installation's status derived from every match
  app.get("/api/broadcast", async (request, reply) => {
    const hidden = await hiddenFrom(request);
    return reply.send(getBroadcastState(
      [...streamMeta].filter(([id]) => !hidden.stream(id)).map(([, meta]) => meta),
      (m) => !(m.matchId && hidden.matchId(m.matchId)) && !(m.message && hidden.text(m.message)),
    ));
  });

  // PATCH /api/broadcast — A paired camera (or the API key) reports on its own match.
  // Older apps think of this as the installation's status; see reportStatus.
  // { matchId } names the match in the schedule (ABL-048); without it, an
  // announcement like "P12 vs AIK" is matched to one of today's matches.
  app.patch<{ Body: { status: string; message?: string; matchId?: string } }>("/api/broadcast", async (request, reply) => {
    if (!(await requireBroadcasterAuth(request, reply))) return;

    const { status, message } = request.body || {};

    if (!status || !VALID_STATUSES.includes(status as BroadcastStatus)) {
      return reply.code(400).send({
        error: "invalid_status",
        message: `Status måste vara en av: ${VALID_STATUSES.join(", ")}`,
      });
    }

    let text = typeof message === "string" && message.trim() ? message : undefined;
    let matchId: string | undefined;
    if (status === "upcoming" || status === "ended") {
      // An announcement must never fail on the schedule: without it, it stays free text.
      try {
        const asked = request.body?.matchId;
        const match = typeof asked === "string" && asked ? await matches.summary(asked) : null;
        if (match) {
          matchId = match.id;
          text ??= matchTitle(match.ownTeam.name, match.opponent.name);
        } else if (text && status === "upcoming") {
          matchId = (await matches.findAnnounced(text, clubDate())) ?? undefined;
        }
      } catch (err) {
        request.log.warn(err, "Could not read the schedule for an announcement");
      }
    }

    reportStatus(await broadcasterOf(request), status as BroadcastStatus, text, matchId);
    return reply.send(getBroadcastState(streamMeta.values()));
  });

  // PUT /api/broadcast/recording-only — the camera films a match without
  // broadcasting it (#300): { on, matchId } or { on, team, opponent } for the
  // match on matchDate (today for older apps), made if there is none. Viewers are told it
  // comes afterwards; sent when a broadcast has ended, that the rest does.
  app.put<{ Body: { on?: unknown; matchId?: unknown; recordingId?: unknown; matchDate?: unknown; team?: unknown; opponent?: unknown } | undefined }>(
    "/api/broadcast/recording-only",
    async (request, reply) => {
      if (!(await requireBroadcasterAuth(request, reply))) return;

      const { on, matchId, team, opponent, recordingId, matchDate = clubDate() } = request.body ?? {};
      if (typeof on !== "boolean") {
        return reply.code(400).send({ error: "invalid_on", message: "Ange om matchen bara spelas in." });
      }
      if (!isMatchDate(matchDate) || (recordingId !== undefined && !isRecordingId(recordingId))) {
        return reply.code(400).send({ error: "invalid_recording", message: "Kontrollera inspelningens id och datum." });
      }
      const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
      const [own, other] = [text(team), text(opponent)];

      const by = await broadcasterOf(request);
      const isPrivate = on && (await decided(isPrivateToFilm({ matchId: text(matchId) || undefined, homeTeam: own || defaultHomeTeam, awayTeam: other || defaultAwayTeam })));
      if (isPrivate === "unknown") return reply.code(503).send(TRY_AGAIN);
      if (isPrivate) {
        return reply.code(409).send({ error: "live_only", message: "Laget visas bara live, så matchen kan inte läggas upp efteråt. Inspelningen finns kvar i telefonen." });
      }
      const announced = !on && recordingId ? await matches.noticeMatch(by, recordingId) : undefined;
      let id: string | null = announced || text(matchId) || null;
      if (!id) {
        const names = [own || defaultHomeTeam, other || defaultAwayTeam] as const;
        // Only a match that is being filmed is worth making
        id = on
          ? (await matches.forRecording(matchDate, ...names, { own: !!own, opponent: !!other })).id
          : await matches.findByTeams(matchDate, ...names);
      }
      const match = id ? await matches.setRecordingOnly(id, on, by, recordingId) : null;
      if (!match) return reply.code(404).send({ error: "match_not_found", message: "Matchen finns inte i schemat längre." });

      // What the camera may have announced as coming live is not
      if (on) streamStartedBy(by);
      return reply.send({ matchId: match.id });
    },
  );
}
