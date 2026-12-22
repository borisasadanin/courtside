/**
 * The hall's scoreboard, for the player to draw on the picture.
 *
 * Both answers have the same shape: per recording, what each of its segments
 * says (scoreboard.ts). The player knows a segment by its address,
 * /api/media/<recording>/<file>, so live and replay need no common clock.
 */
import { gzipSync } from "node:zlib";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { requireViewerAuth } from "../auth.js";
import { savedGraphics, type GraphicChoice } from "../graphics.js";
import { recordingsOfFilm, readFilmOgrafHistory } from "../films.js";
import { readOgrafHistory } from "../ograf-history.js";
import type { OgrafEvent } from "../ograf-events.js";
import { readScoreboard, type SegmentScoreboard } from "../scoreboard.js";
import { PHONE_PART } from "../recording-timeline.js";
import { collectors, minio, streamMeta } from "../state.js";

/** Smaller answers are not worth packing. */
const GZIP_FROM = 2048;

interface Answer {
  /** As on the match's cards: the club's own team and the opponent. */
  teams: { own: string | null; opponent: string | null };
  graphics: GraphicChoice;
  recordings: Record<string, Omit<SegmentScoreboard, "card">[]>;
  /** Every manually marked segment, independently of the live scoreboard cursor. */
  cards?: Record<string, string[]>;
  matchId?: string;
  events?: Omit<OgrafEvent, "cameraId">[];
  /** Live: send it back as `after` to get only what is new. */
  next?: string;
}

/** A whole match is some hundred kilobytes of much the same thing: a tenth when packed. */
function send(request: FastifyRequest, reply: FastifyReply, answer: Answer): FastifyReply {
  const body = JSON.stringify(answer);
  reply.type("application/json").header("Cache-Control", "no-store").header("Vary", "Accept-Encoding");
  if (body.length < GZIP_FROM || !/\bgzip\b/.test(String(request.headers["accept-encoding"] ?? ""))) return reply.send(body);
  return reply.header("Content-Encoding", "gzip").send(gzipSync(body));
}

function markedFiles(records: SegmentScoreboard[]): string[] {
  return records.filter((record) => record.card === true).map(({ file }) => file);
}

function publicScores(records: SegmentScoreboard[]): Answer["recordings"][string] {
  return records.map(({ file, last, changes, matchAnchors }) => ({ file, last, changes, ...(matchAnchors && { matchAnchors }) }));
}

function publicEvents(events: OgrafEvent[]): NonNullable<Answer["events"]> {
  return events.map(({ cameraId: _cameraId, ...event }) => event);
}

export default async function scoreboardRoutes(app: FastifyInstance): Promise<void> {
  // GET /api/streams/:id/scoreboard?after=<next> — the part being filmed, as in the DVR playlist
  app.get<{ Params: { id: string }; Querystring: { after?: string } }>("/api/streams/:id/scoreboard", async (request, reply) => {
    if (!requireViewerAuth(request, reply)) return;
    const { id } = request.params;
    const meta = streamMeta.get(id);
    if (!meta) return reply.code(404).send({ error: "Stream not found" });

    const collector = collectors.get(id);
    const graphics = savedGraphics(meta.graphics);
    const heldPart = graphics.cameraControlled && (meta.pausedAt || meta.stoppedAt) ? meta.partNumber : 0;
    const part = collector?.getPartNumber() ?? heldPart;
    const all = collector?.getScoreboard() ?? (heldPart ? await readScoreboard(minio, id, heldPart).catch(err => {
      request.log.warn(err, "Could not read the completed graphics part");
      return [];
    }) : []);
    // "<part>.<how many>". Of another part, or more than there is: from the beginning.
    const [, ofPart, count] = /^(\d{1,6})\.(\d{1,9})$/.exec(String(request.query.after ?? "")) ?? [];
    const from = Number(ofPart) === part && Number(count) <= all.length ? Number(count) : 0;
    const cards = markedFiles(all);
    const events = meta.matchId ? await readFilmOgrafHistory(id, meta.matchId).then(publicEvents).catch((err) => {
      request.log.warn(err, "Could not read camera graphics");
      return undefined;
    }) : undefined;
    const includeTimeline = graphics.cameraControlled || Boolean(events?.length);
    return send(request, reply, {
      ...(includeTimeline && events && { events }),
      ...(includeTimeline && meta.matchId && { matchId: meta.matchId }),
      teams: { own: meta.homeTeam ?? null, opponent: meta.awayTeam ?? null },
      graphics,
      recordings: { [id]: publicScores(all.slice(from)) },
      ...(cards.length > 0 && { cards: { [id]: cards } }),
      next: `${part}.${all.length}`,
    });
  });

  // GET /api/vod/:id/scoreboard — a whole film, every recording in it
  app.get<{ Params: { id: string } }>("/api/vod/:id/scoreboard", async (request, reply) => {
    if (!requireViewerAuth(request, reply)) return;
    const { id } = request.params;
    try {
      const film = recordingsOfFilm(await minio.readVodIndex(), id);
      if (film.length === 0) return reply.code(404).send({ error: "Recording not found" });
      const recordings: Answer["recordings"] = {};
      const cards: NonNullable<Answer["cards"]> = {};
      for (const recording of film) {
        const parts = Math.max(0, ...(recording.pauses ?? []).map((p) => p.n)) + 1;
        const partNumbers = Array.from({ length: parts }, (_, i) => i + 1);
        if (recording.localRecording && !partNumbers.includes(PHONE_PART)) partNumbers.push(PHONE_PART);
        const records = await Promise.all(partNumbers.map(part => readScoreboard(minio, recording.id, part)));
        const all = records.flat();
        recordings[recording.id] = publicScores(all);
        const marked = markedFiles(all);
        if (marked.length > 0) cards[recording.id] = marked;
      }
      const matchId = film[0].matchId;
      const events = matchId ? await readOgrafHistory(minio, film[0].id, matchId).then(publicEvents).catch((err) => {
        request.log.warn(err, "Could not read camera graphics");
        return undefined;
      }) : undefined;
      const graphics = savedGraphics(film[0].graphics);
      const includeTimeline = graphics.cameraControlled || Boolean(events?.length);
      return send(request, reply, {
        ...(includeTimeline && events && { events }),
        ...(includeTimeline && matchId && { matchId }),
        teams: { own: film[0].homeTeam || null, opponent: film[0].awayTeam || null },
        graphics,
        recordings,
        ...(Object.keys(cards).length > 0 && { cards }),
      });
    } catch (err) {
      request.log.error(err, "Failed to read the scoreboard");
      return reply.code(500).send({ error: "Failed to load the scoreboard" });
    }
  });
}
