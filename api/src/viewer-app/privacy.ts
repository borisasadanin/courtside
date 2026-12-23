/**
 * What the club's own website must not show (contract section 4).
 *
 * A team for which somebody has chosen who may watch it in the viewer app is
 * private: the team, its matches, broadcasts, films and clips are left out for
 * everyone but the admin and the paired cameras (sight.ts), as if they did not
 * exist. That goes for what was recorded before the choice as well. This is
 * the one place that decides it; every route asks here.
 *
 * It follows from what is stored, not from SPORTALONG_URL: switching the
 * viewer app off must not turn anything public. An installation where no team
 * was ever made private hides nothing and reads nothing extra.
 */
import { config } from "../config.js";
import { groupFilms } from "../films.js";
import { MatchError, type TeamRef } from "../matches.js";
import { matches, minio, streamMeta, teams } from "../state.js";
import { teamKey, type PrivateTeams } from "../teams.js";
import { liveOnlyStreams } from "./live-only.js";
import { INSTALLATION_KEY } from "./store.js";

type Refs = { id?: string; ownTeam: TeamRef; opponent: TeamRef };
/** The parts of a stream or a recording that say which match it is. */
type OfMatch = { matchId?: string; homeTeam?: string; awayTeam?: string };

/** What is hidden from somebody. Whatever is not known is hidden, as soon as anything is. */
export interface Hidden {
  /** Whether there is anything to hide at all. */
  any: boolean;
  team(id: string): boolean;
  match(match: Refs): boolean;
  matchId(id: string): boolean;
  /** A stream or a recording, also as the origin of a clip or a file. */
  stream(id: string): boolean;
  /** By what is noted of a match that may since have been deleted. Here, not knowing the match is not enough. */
  of(noted: OfMatch): boolean;
  /** Free text that names a private team, like a camera's "P12 vs AIK". */
  text(text: string): boolean;
}

const every = (hidden: boolean): Hidden => ({
  any: hidden,
  team: () => hidden,
  match: () => hidden,
  matchId: () => hidden,
  stream: () => hidden,
  of: () => hidden,
  text: () => hidden,
});
export const NOTHING = every(false);
const EVERYTHING = every(true);

function isPrivateRef(ref: TeamRef, p: PrivateTeams): boolean {
  if (ref.id && p.ids.has(ref.id)) return true;
  if (ref.id && p.known.has(ref.id)) return false;
  return p.names.has(teamKey(ref.name));
}

const isPrivateRefs = (m: Refs, p: PrivateTeams) => isPrivateRef(m.ownTeam, p) || isPrivateRef(m.opponent, p);

function isPrivateOf(of: OfMatch, refs: Map<string, Refs>, p: PrivateTeams): boolean {
  const match = of.matchId ? refs.get(of.matchId) : undefined;
  if (match && isPrivateRefs(match, p)) return true;
  return [of.homeTeam, of.awayTeam].some((name) => !!name && p.names.has(teamKey(name)));
}

/** Whether a camera's own team is one the club has: picked, or named as one is. */
function isKnownOwn(ref: TeamRef, p: PrivateTeams): boolean {
  if (ref.id && p.known.has(ref.id)) return p.ownIds.has(ref.id);
  return p.ownNames.has(teamKey(ref.name));
}

/**
 * Whether a match is a private team's, by its teams.
 * Throws when it cannot be told.
 */
export async function isPrivateMatch(of: OfMatch): Promise<boolean> {
  const p = await privateTeams();
  if (p.ids.size === 0) return false;
  return isPrivateOf(of, of.matchId ? await matches.teamRefs() : new Map(), p);
}

/**
 * Whether a match about to be filmed, or received, must be treated as a private
 * team's. Also when the camera has not said which of the club's teams it films:
 * where one is private, it may be that one. Throws when it cannot be told.
 */
export async function isPrivateToFilm(of: OfMatch): Promise<boolean> {
  const p = await privateTeams();
  if (p.ids.size === 0) return false;
  const refs = of.matchId ? await matches.teamRefs() : new Map<string, Refs>();
  const own = (of.matchId ? refs.get(of.matchId)?.ownTeam : undefined) ?? { name: of.homeTeam ?? "" };
  return !isKnownOwn(own, p) || isPrivateOf(of, refs, p);
}

/** The same for a phone's recording. A broadcast of it was decided about when it began. */
export async function isPrivateRecording({ streamIds, ...of }: OfMatch & { streamIds: string[] }): Promise<boolean> {
  for (const id of streamIds) if (await isPrivateStream(id)) return true;
  if ((await privateTeams()).ids.size === 0) return false;
  const wasPublic = streamIds.some((id) => streamMeta.has(id)) || (await minio.readVodIndex()).some((v) => streamIds.includes(v.id));
  return wasPublic ? isPrivateMatch(of) : isPrivateToFilm(of);
}

/** Refuse other teams for a match on air, when it was decided about as something else than it would be. */
export async function refuseOnAir(matchId: string, next: Refs): Promise<void> {
  const on = [...streamMeta.values()].filter((m) => m.matchId === matchId && !m.stoppedAt);
  if (on.length === 0) return;
  const p = await privateTeams();
  if (p.ids.size === 0 && !on.some((m) => m.liveOnly)) return;
  const isPrivate = isPrivateRefs(next, p);
  const stays = isPrivate || (p.ids.size > 0 && !isKnownOwn(next.ownTeam, p));
  if (on.some((m) => (m.liveOnly ? !stays : isPrivate))) {
    throw new MatchError("Matchen sänds nu. Det nya laget har ett annat val för vem som får se, så byt lag när sändningen är slut.", 409);
  }
}

/** Whether nothing may be made of a stream: it was only live, or its match has become private. Unknown ids are neither. */
export async function isPrivateStream(id: string): Promise<boolean> {
  const meta = streamMeta.get(id);
  if (meta?.liveOnly) return true;
  if ((await privateTeams()).ids.size === 0) return false;
  if (!meta && (await liveOnlyStreams()).some((s) => s.id === id)) return true;
  const of = meta ?? (await minio.readVodIndex()).find((v) => v.id === id);
  return of ? isPrivateMatch(of) : false;
}

/** The storage in which private teams have been seen since the server started. */
let seenIn: unknown;

async function privateTeams(): Promise<PrivateTeams> {
  const p = await teams.privateTeams();
  if (p.ids.size > 0) seenIn = minio;
  return p;
}

/**
 * Whether there may be private teams, asked when something could not be read.
 * Only then does not knowing change anything: a club whose registry can be read
 * and has none goes on as it always has, also when it uses the viewer app.
 */
export async function mayHavePrivate(): Promise<boolean> {
  if (seenIn === minio || [...streamMeta.values()].some((m) => m.liveOnly)) return true;
  try {
    return (await privateTeams()).ids.size > 0;
  } catch { /* the registry is what cannot be read */ }
  if (config.SPORTALONG_URL) return true;
  // Written the first time the viewer app was switched on, so before any team could choose
  try {
    return (await minio.readFileIfExists(INSTALLATION_KEY)) !== null;
  } catch {
    return false;
  }
}

/** The answer, or "unknown" when it cannot be told and may matter. The camera is then to try again. */
export async function decided(answer: Promise<boolean>): Promise<boolean | "unknown"> {
  try {
    return await answer;
  } catch {
    return (await mayHavePrivate()) ? "unknown" : false;
  }
}

/** For a 503, which the camera sends again. */
export const TRY_AGAIN = { error: "try_again", message: "Det gick inte just nu. Försök igen om en stund." };

/**
 * How many streams the health check tells of. It is open to anyone, so without
 * the private ones, but whoever has the installation's key is told of them all:
 * an update from Courtside's own site must not interrupt a private match.
 */
export function healthStreamCount(active: number, key?: unknown): number {
  if (config.API_KEY && key === config.API_KEY) return active;
  return Math.max(0, active - [...streamMeta.values()].filter((m) => m.liveOnly && !m.stoppedAt && !m.pausedAt).length);
}

/** Video is asked for in pieces, seconds apart: the recordings are not read again for each. */
const PIECES_MS = 3000;
let recent: { hidden: Hidden; at: number; storage: unknown } | null = null;

/** What the public does not see. `pieces`: for one of very many requests in a row. */
export async function hiddenFromPublic({ pieces = false } = {}): Promise<Hidden> {
  if (pieces && recent && recent.storage === minio && Math.abs(Date.now() - recent.at) < PIECES_MS) return recent.hidden;
  try {
    const p = await privateTeams();
    if (p.ids.size === 0 && ![...streamMeta.values()].some((m) => m.liveOnly)) return NOTHING;

    const at = Date.now();
    // Without the recordings each of them is hidden, but what is on air is known without them
    let whole = true;
    const [refs, vods, onlyLive] = await Promise.all([
      matches.teamRefs(),
      minio.readVodIndex().catch(() => { whole = false; return []; }),
      liveOnlyStreams(),
    ]);
    const recordings = new Map<string, boolean>();
    // A film is one thing to whoever watches it: one private recording hides it all
    for (const film of groupFilms(vods)) {
      const hidden = film.some((v) => isPrivateOf(v, refs, p));
      for (const v of film) recordings.set(v.id, hidden);
    }
    for (const s of onlyLive) recordings.set(s.id, true);
    // A match filmed by a camera that never said for which team
    const unnamed = new Set([
      ...onlyLive.map((s) => s.matchId),
      ...[...streamMeta.values()].filter((m) => m.liveOnly).map((m) => m.matchId),
    ]);
    const hidesMatch = (m: Refs) => isPrivateRefs(m, p) || (!!m.id && unnamed.has(m.id) && !isKnownOwn(m.ownTeam, p));

    const hidden: Hidden = {
      any: true,
      team: (id) => p.ids.has(id) || !p.known.has(id),
      match: hidesMatch,
      matchId: (id) => {
        const m = refs.get(id);
        return !m || hidesMatch(m);
      },
      stream: (id) => {
        const meta = streamMeta.get(id);
        if (!whole && (!meta || meta.stoppedAt)) return true;
        if (meta) return meta.liveOnly === true || recordings.get(id) === true || isPrivateOf(meta, refs, p);
        return recordings.get(id) ?? true;
      },
      of: (noted) => isPrivateOf(noted, refs, p),
      text: (text) => {
        const [own, other] = text.split(/\s+vs\.?\s+/i);
        if (other !== undefined && !p.ownNames.has(teamKey(own))) return true;
        const words = ` ${teamKey(text)} `;
        return [...p.names].some((name) => words.includes(` ${name} `) || words.includes(` ${name}s `));
      },
    };
    if (whole) recent = { hidden, at, storage: minio };
    return hidden;
  } catch {
    return (await mayHavePrivate()) ? EVERYTHING : NOTHING;
  }
}
