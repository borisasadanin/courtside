/**
 * What the photographer says of a match besides filming it: which match it was,
 * and the result. Both may come late (#298, #262): the question "Vilken match är
 * det?" may be answered after the upload, and a match that was only recorded has
 * no replay to set its result on until it has been made.
 *
 * The phone then sends its manifest again. The pictures are the same, so nothing
 * is made anew; the replay there is gets moved to the right match, with its
 * highlights and the opponent's space, and gets the result.
 */
import crypto from "node:crypto";
import { defaultAwayTeam, defaultHomeTeam } from "./club-config.js";
import { config } from "./config.js";
import { filmResult, recordingsOfFilm } from "./films.js";
import { guestMp4Key, guestThumbnailKey } from "./guest-spaces.js";
import { matchTitle, type MatchSummary } from "./matches.js";
import { joinFilm, matchFor, type RecordingServices } from "./recording-job.js";
import type { Manifest, ManifestEvent } from "./recording-manifest.js";
import type { MatchResult, VodEntry } from "./types.js";

/** The part of a manifest that may change when the filming is over. */
export interface Told {
  matchId?: string;
  team: string;
  opponent: string;
  matchDate: string;
  /** `at` by the phone's clock, `setAt` by the server's. */
  result?: { home: number; away: number; at: string; setAt: string };
}

export function toldIn(manifest: Manifest, skewMs: number, now: number): Told {
  const last = manifest.events.filter((e) => e.type === "result").at(-1);
  return {
    ...(manifest.matchId && { matchId: manifest.matchId }),
    team: manifest.team,
    opponent: manifest.opponent,
    matchDate: manifest.matchDate,
    ...(last && { result: { home: last.home, away: last.away, at: last.at, setAt: new Date(Math.min(now, Date.parse(last.at) + skewMs)).toISOString() } }),
  };
}

/** The manifest as if it had been sent with this. */
export function withTold(manifest: Manifest, told: Told | undefined): Manifest {
  if (!told) return manifest;
  const { matchId: _before, ...rest } = manifest;
  const events: ManifestEvent[] = manifest.events.filter((e) => e.type !== "result");
  if (told.result) events.push({ id: "result", type: "result", at: told.result.at, home: told.result.home, away: told.result.away });
  return { ...rest, ...(told.matchId && { matchId: told.matchId }), team: told.team, opponent: told.opponent, matchDate: told.matchDate, events };
}

/** Everything else: the files, and what happened while they were filmed. */
export function filmedIn(manifest: Manifest): string {
  const { mode, streamIds, parts, events } = manifest;
  return crypto.createHash("sha256").update(JSON.stringify([mode, streamIds, parts, events.filter((e) => e.type !== "result")])).digest("hex");
}

/** Which match is meant. The teams only matter when none was picked. */
const matchKey = (t: Told) => (t.matchId ? `id ${t.matchId}` : JSON.stringify([t.matchDate, t.team, t.opponent]));
const resultKey = (t: Told) => (t.result ? `${t.result.home}-${t.result.away} ${t.result.at}` : "");

export const sameMatch = (a: Told, b: Told): boolean => matchKey(a) === matchKey(b);
/** Nothing in it that the replay would have to follow. One that says nothing, from before this was kept, has nothing to follow. */
export function sameTold(a: Told | undefined, b: Told | undefined): boolean {
  return !a || !b || (sameMatch(a, b) && resultKey(a) === resultKey(b));
}

export interface ToldJob {
  recordingId: string;
  streamId: string | null;
  /** Empty when nothing was broadcast. Only then is the match the photographer's to say. */
  streamIds: string[];
  /** What the replay follows now, and what it is to follow. */
  before: Told;
  now: Told;
  /** Whether another recording, not finished yet, is on its way to this match. */
  awaited: (match: MatchSummary) => Promise<boolean>;
}

/**
 * Make the replay follow what the phone says now. Without a replay there is
 * only the match it would have been on to tidy up. Safe to repeat: it may have
 * been cut off anywhere. Returns the match when the replay was moved.
 */
export async function follow(services: RecordingServices, job: ToldJob): Promise<MatchSummary | null> {
  const { storage, matches, deletedMarks, log } = services;
  const { before, now } = job;
  const ids = job.streamIds.length > 0 ? job.streamIds : job.streamId ? [job.streamId] : [];
  for (const id of ids) if (await deletedMarks.has("stream", id)) return null;

  let match: MatchSummary | null = null;
  if (job.streamIds.length === 0 && !sameMatch(before, now)) {
    const entry = (await storage.readVodIndex()).find((e) => e.id === job.streamId);
    if (entry) {
      match = await matchFor(services, now);
      // Tried again, rather than left on the wrong match for good.
      if (!match) throw new Error("matchen gick inte att läsa eller lägga till");
    }
    const was = [entry?.matchId, before.matchId ?? (await matches.findByTeams(before.matchDate, before.team || defaultHomeTeam, before.opponent || defaultAwayTeam))];
    if (entry && match) {
      await move(services, job.recordingId, entry, match);
      log.info(`Recording ${job.recordingId}: replay ${entry.id} is moved to ${matchTitle(match.ownTeam.name, match.opponent.name)} ${match.date}`);
    }
    for (const id of new Set(was)) if (id && id !== (match?.id ?? now.matchId)) await leaveMatch(services, id, match?.id ?? now.matchId, job);
  }
  if (now.result && resultKey(before) !== resultKey(now)) await setResult(services, ids, now.result);
  return match;
}

/** The replay of `entry` was of this match, and is not any more. */
async function leaveMatch({ storage, matches }: RecordingServices, id: string, to: string | undefined, job: ToldJob): Promise<void> {
  const old = await matches.get(id);
  if (!old) return;
  // The MVP is one of the match's own clips, and goes with it. One chosen on the other match stands.
  if (old.mvp && job.streamId && to && (await storage.readClipsIndex()).some((c) => c.id === old.mvp!.clipId && c.streamId === job.streamId)) {
    if ((await matches.get(to))?.mvp === undefined) await matches.setMvp(to, old.mvp);
    await matches.clearMvp(id);
  }
  const waiting = await matches.summary(id);
  if (!waiting || (await job.awaited(waiting)) || !(await matches.removeIfEmpty(id))) return;
  // Viewers were told to wait for it there.
  if (waiting.notLive && to) await matches.setNotLive(to, true);
}

async function move(services: RecordingServices, recordingId: string, entry: VodEntry, match: MatchSummary): Promise<void> {
  const { storage } = services;
  if (entry.matchId !== match.id) {
    await leaveFilm(services, entry);
    const homeTeam = match.ownTeam.name;
    const awayTeam = match.opponent.name;
    const others = (await storage.readVodIndex()).filter((e) => e.matchId === match.id && e.id !== entry.id);
    await storage.updateVodEntry(entry.id, {
      matchId: match.id, homeTeam, awayTeam, matchDate: match.date, location: match.venue ?? "",
      // A title the admin wrote by hand stays.
      ...(entry.matchTitle === matchTitle(entry.homeTeam, entry.awayTeam) && { matchTitle: matchTitle(homeTeam, awayTeam) }),
      // The admin has the last word on the match it comes to.
      ...(entry.result?.setBy === "camera" && others.some((e) => e.result?.setBy === "admin") && { result: undefined }),
    });
  }
  // As when it was made: one film with what the camera filmed of that match besides.
  await joinFilm(storage, [entry.id], [entry.id]);
  await moveGuestSpace(services, recordingId, entry.id);
}

/** Take a recording out of its film. What is left is one without it. */
async function leaveFilm({ storage }: RecordingServices, entry: VodEntry): Promise<void> {
  const film = recordingsOfFilm(await storage.readVodIndex(), entry.id);
  const rest = film.filter((e) => e.id !== entry.id);
  const [next] = rest;
  if (!next) return;
  // Cover and result are kept on the first. The cover is a highlight, and stays with its recording.
  const cover = film[0].coverClipId;
  const ofEntry = cover ? (await storage.readClipsIndex()).some((c) => c.id === cover && c.streamId === entry.id) : false;
  if (film[0].id === entry.id) {
    // The others first: cut off here, they are found again through the first of them.
    for (const e of rest.slice(1)) await storage.updateVodEntry(e.id, { continues: next.id });
    const result = entry.result?.setBy === "admin" ? entry.result : undefined;
    await storage.updateVodEntry(next.id, {
      continues: undefined,
      ...(cover && !ofEntry && { coverClipId: cover }),
      ...(result && !filmResult(rest) && { result }),
    });
    if (cover && !ofEntry) await storage.updateVodEntry(entry.id, { coverClipId: undefined });
  } else {
    if (cover && ofEntry) await storage.updateVodEntry(film[0].id, { coverClipId: undefined });
    await storage.updateVodEntry(entry.id, { continues: undefined, ...(cover && ofEntry && { coverClipId: cover }) });
  }
}

/**
 * The opponent's highlights go with the replay. Another opponent must not see
 * them with a code they may have been given already, so the clips get the new
 * match's space, with a code of its own.
 */
async function moveGuestSpace({ storage, guestSpaces }: RecordingServices, recordingId: string, streamId: string): Promise<void> {
  const entry = (await storage.readVodIndex()).find((e) => e.id === streamId);
  const space = (await guestSpaces.list()).find((s) => s.streamIds.includes(streamId));
  if (!entry?.matchId || !space) return;
  if (space.matchId !== entry.matchId) {
    const info = {
      streamId, matchId: entry.matchId, homeTeam: entry.homeTeam, awayTeam: entry.awayTeam,
      ...(entry.location && { venue: entry.location }), matchDate: entry.matchDate,
      ...(space.endedAt && { endedAt: space.endedAt }),
    };
    if (!(await guestSpaces.renameMatch(space.id, info))) {
      // The same id each time, so that files copied before a cut-off are used.
      const fresh = crypto.createHmac("sha256", `${config.API_KEY}\0space`).update(`${recordingId} ${entry.matchId}`).digest("hex").slice(0, 16);
      const to = (await guestSpaces.list()).find((s) => s.matchId === entry.matchId)?.id ?? fresh;
      for (const clip of space.clips.filter((c) => c.streamId === streamId)) {
        for (const [key, type] of [[guestMp4Key, "video/mp4"], [guestThumbnailKey, "image/jpeg"]] as const) {
          if ((await storage.objectSize(key(space.id, clip.id))) === null) continue;
          await storage.uploadBuffer(key(to, clip.id), await storage.downloadBuffer(key(space.id, clip.id)), type);
        }
      }
      await guestSpaces.moveStream(space.id, to, info);
    }
  }
  await guestSpaces.clearMoved(streamId);
  const result = filmResult(recordingsOfFilm(await storage.readVodIndex(), streamId));
  if (result) await guestSpaces.noteResult(streamId, result);
}

/** Set the result on the film, unless something newer is there, or the admin has set a newer one for the match. */
async function setResult({ storage, guestSpaces, log }: RecordingServices, ids: string[], told: NonNullable<Told["result"]>): Promise<void> {
  const entries = await storage.readVodIndex();
  const known = entries.find((e) => ids.includes(e.id));
  if (!known) return;
  const film = recordingsOfFilm(entries, known.id);
  const newer = (r: MatchResult | undefined) => !!r && Date.parse(r.setAt) > Date.parse(told.setAt);
  const ofMatch = known.matchId ? entries.filter((e) => e.matchId === known.matchId && e.result?.setBy === "admin") : [];
  if (newer(filmResult(film)) || ofMatch.some((e) => newer(e.result))) {
    log.info(`A late result for ${known.id} is not used: one has been set since`);
    return;
  }
  const result: MatchResult = { home: told.home, away: told.away, setBy: "camera", setAt: told.setAt };
  await storage.updateVodEntry(film[0].id, { result });
  for (const e of film.slice(1)) if (e.result) await storage.updateVodEntry(e.id, { result: undefined });
  for (const e of film) await guestSpaces.noteResult(e.id, result);
}
