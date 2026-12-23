/**
 * The viewer app's side of the platform (contract sections 3 to 5): who may
 * see what, and what a team looks like to those who may. The rule throughout is
 * that what is not known is a no.
 */
import { config } from "../config.js";
import { isAnnounced } from "../broadcast-state.js";
import { clubManifest, defaultAwayTeam, defaultHomeTeam } from "../club-config.js";
import { clubDate, TIME_ZONE, type MatchSummary, type MatchTeam } from "../matches.js";
import { matches, minio, restreamer, streamMeta, teams, type StreamMeta } from "../state.js";
import { streamsKnown } from "../stream-meta-store.js";
import { teamKey, type Team, type ViewerAccess, type ViewerSharing } from "../teams.js";
import { Central } from "./central.js";
import { Covers, type Cover } from "./covers.js";
import { broadcastIdOf, invitationOf, isInvitationSecret } from "./keys.js";
import { liveOnlyStreams } from "./live-only.js";
import { Relay } from "./relay.js";
import { decidedBy, decidedByOthers, stricter, type Decided } from "./sharing.js";
import { ViewerStore, type Invitation, type InvitationModel } from "./store.js";

const PROCESSES_MS = 3000;
/** After a pause it takes a moment before there is picture again. Until then the match is awaited, not lost. */
const RESUMING_MS = 20_000;
const MAX_SCHEDULE = 50;
const TIDY_MS = 60 * 60 * 1000;
/** How often what is on is looked at, also when nobody watches. */
const WATCH_MS = 3000;

// --- The rule (contract section 4) ---

export interface Decisions {
  model: InvitationModel;
  access: ViewerAccess | undefined;
  opponent: ViewerSharing | undefined;
  match: ViewerSharing | undefined;
}

/** Whether a match exists for a team's invited viewers, given that the central has approved the club. */
export function maySee({ model, access, opponent, match }: Decisions): boolean {
  return model === "guest" && access === "invitation" && opponent !== "denied" && match !== "denied"
    && (match === "allowed" || opponent === "allowed");
}

// --- What viewers get ---

type BroadcastState = "waiting" | "live" | "period_break" | "timeout" | "interrupted" | "ended";

interface MatchInfo {
  opponent: string | null;
  opponentShortName: string | null;
  date: string | null;
  time: string | null;
  timeZone: string;
  venue: string | null;
}

export interface Broadcast {
  id: string;
  state: BroadcastState;
  revision: string | null;
  period: number | null;
  match: MatchInfo | null;
  cover: Cover;
}

export type Access = { ok: true; invitation: Invitation; team: Team } | { ok: false; reason: "ended" | "unknown" };

/** A match as one of its own teams sees it. */
export interface TeamMatch {
  /** The match's id, or "stream-<id>" for a broadcast that never got one. */
  key: string;
  match: MatchSummary | null;
  opponent: MatchTeam | null;
  opponentSharing: ViewerSharing | undefined;
  sharing: ViewerSharing | undefined;
  /** What the other one has decided about the match, when it too is the club's own. */
  otherSharing: ViewerSharing | undefined;
}

type Stream = [id: string, meta: StreamMeta];
type OnAir = { state: BroadcastState; streamId: string | null; revision: string | null; period: number | null; since: string; known: boolean };

const RANK: BroadcastState[] = ["live", "period_break", "timeout", "interrupted", "waiting", "ended"];

export class ViewerApp {
  readonly store = new ViewerStore(() => minio);
  readonly central = new Central(() => this.store.installation());
  readonly covers = new Covers(this.store);
  private readonly relay = new Relay();
  /** The camera each match is shown from, for as long as it has picture. */
  private readonly chosen = new Map<string, string>();
  private processes: { at: number; running: Promise<Set<string> | null> } | null = null;

  start(log: { info(msg: string): void; warn(obj: unknown, msg?: string): void }): void {
    this.central.start(log);
    setInterval(() => void this.watch(), WATCH_MS).unref();
    void this.tidy(log);
    setInterval(() => {
      this.relay.keep(streamMeta);
      const keys = new Set([...streamMeta].map(([id, meta]) => keyOf(id, meta)));
      for (const key of this.chosen.keys()) if (!keys.has(key)) this.chosen.delete(key);
      void this.tidy(log);
    }, TIDY_MS).unref();
  }

  /**
   * Delete what has been kept long enough: at start and every hour. A deletion
   * that failed is made again here, so nothing stays because storage was away.
   */
  async tidy(log: { warn(obj: unknown, msg?: string): void }): Promise<void> {
    const attempt = (what: string, work: Promise<unknown>) => work.catch((err) => log.warn(err, `Could not clear ${what}`));
    await attempt("old reports", this.store.sweepReports());
    await attempt("old pictures", (async () => {
      for (const teamId of Object.keys(await this.store.pages.read())) {
        if (!(await teams.get(teamId))) await attempt(`team ${teamId}`, this.teamGone(teamId));
        else await attempt(`match pictures of team ${teamId}`, this.covers.removeOld(teamId));
      }
    })());
  }

  /** Follow the broadcasts viewers may see, so the first to look is told right whether there is picture. */
  async watch(): Promise<void> {
    await Promise.all([...streamMeta]
      .filter(([, m]) => m.liveOnly && !m.stoppedAt && !m.pausedAt)
      .map(([id, m]) => this.relay.look(id, m)));
  }

  // --- Access ---

  /** Asked on every request: nothing of an earlier answer is remembered. */
  async access(authorization: unknown): Promise<Access> {
    const ended: Access = { ok: false, reason: "ended" };
    const grant = typeof authorization === "string" && authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
    const id = grant && invitationOf(grant);
    if (!id) return ended;
    try {
      const invitation = (await this.store.invitations.read()).find((i) => i.id === id);
      if (!invitation || !isActive(invitation)) return ended;
      if ((await this.store.installation()).invitationModel !== "guest") return ended;
      const team = await this.openTeam(invitation.teamId);
      if (!team) return ended;
      // Paused, waiting or not reached: the phone keeps its connection and hides what it shows
      if (this.central.approval() !== "approved") return { ok: false, reason: "unknown" };
      return { ok: true, invitation, team };
    } catch {
      return { ok: false, reason: "unknown" };
    }
  }

  /** The secret of a link against what it opens. Throws when storage cannot say. */
  async join(id: string, secret: string): Promise<{ status: "joined"; team: Team; invitation: Invitation } | { status: "not_available" | "invitation_ended" | "unknown" }> {
    const right = isInvitationSecret(id, secret);
    const invitation = (await this.store.invitations.read()).find((i) => i.id === id);
    if (!right || !invitation) return { status: "not_available" };
    if (!isActive(invitation)) return { status: "invitation_ended" };
    const team = (await this.store.installation()).invitationModel === "guest" ? await this.openTeam(invitation.teamId) : null;
    if (!team) return { status: "not_available" };
    const approval = this.central.approval();
    if (approval !== "approved") return { status: approval === "unknown" ? "unknown" : "not_available" };
    return { status: "joined", team, invitation };
  }

  private async openTeam(id: string): Promise<Team | null> {
    if ((await teams.viewerSettings(id))?.viewerAccess !== "invitation") return null;
    const team = await teams.get(id);
    return team?.own ? team : null;
  }

  // --- Matches ---

  /** The match from the team's side, or null when it is not the team's. */
  private async sideOf(teamId: string, key: string, sides: [MatchTeam, MatchTeam], match: MatchSummary | null, decided: Decided): Promise<TeamMatch | null> {
    const at = sides.findIndex((t) => t.id === teamId);
    if (at === -1) return null;
    const other = sides[1 - at];
    const settings = other.id ? await teams.viewerSettings(other.id) : null;
    // Two of the club's own: one that is closed is closed in the other's matches too
    // … and a team that has left the registry has not taken back its no
    const saidNo = settings ? settings.viewerAccess === "closed" : await teams.removedSaidNo(other.name);
    const opponentSharing = saidNo ? "denied" : settings?.viewerSharing;
    const sharing = decidedBy(decided, teamId);
    const otherSharing = decidedByOthers(decided, teamId);
    return { key, match, opponent: teamKey(other.name) === teamKey(defaultAwayTeam) ? null : other, opponentSharing, sharing, otherSharing };
  }

  async teamMatches(teamId: string, which: { from?: string; ids?: Set<string> }): Promise<TeamMatch[]> {
    const found = await Promise.all((await matches.withSharing(which)).map(({ match, decided }) =>
      this.sideOf(teamId, match.id, [match.ownTeam, match.opponent], match, decided)));
    return found.filter((m) => m !== null);
  }

  /** The team's streams that are on or have just ended, by match. */
  async onAirOf(teamId: string): Promise<{ on: TeamMatch; streams: Stream[] }[]> {
    const groups = new Map<string, Stream[]>();
    for (const stream of streamMeta) {
      const key = keyOf(...stream);
      groups.set(key, [...(groups.get(key) ?? []), stream]);
    }
    if (groups.size === 0) return [];
    const byKey = new Map((await this.teamMatches(teamId, { ids: new Set(groups.keys()) })).map((m) => [m.key, m]));
    const out: { on: TeamMatch; streams: Stream[] }[] = [];
    for (const [key, streams] of groups) {
      let on = byKey.get(key) ?? null;
      if (!on && ((await matches.summary(key)) === null)) {
        // No match in the schedule: the names it was started with
        const [, meta] = streams[0];
        const side = async (name: string): Promise<MatchTeam> =>
          (await teams.findByName(name)) ?? { id: "", name, shortName: name, color: "", own: false };
        on = await this.sideOf(teamId, key, [await side(meta.homeTeam ?? defaultHomeTeam), await side(meta.awayTeam ?? defaultAwayTeam)], null, meta);
      }
      if (on) out.push({ on, streams });
    }
    return out;
  }

  async isOnAir(teamId: string): Promise<boolean> {
    return (await this.onAirOf(teamId)).some(({ streams }) => streams.some(([, m]) => !m.stoppedAt));
  }

  /** Whether the decisions let a team's viewers see a match, given that the central has approved the club. */
  async isAllowed(teamId: string, m: TeamMatch): Promise<boolean> {
    return maySee({
      model: (await this.store.installation()).invitationModel,
      access: (await teams.viewerSettings(teamId))?.viewerAccess,
      opponent: m.opponentSharing,
      match: stricter(m.sharing, m.otherSharing),
    });
  }

  /** Matches that are over, although nothing was recorded that says so. */
  async endedMatches(): Promise<Set<string>> {
    const ended = new Set((await liveOnlyStreams()).filter((s) => s.endedAt && s.matchId).map((s) => s.matchId!));
    for (const meta of streamMeta.values()) if (meta.matchId && meta.endedBy === "camera") ended.add(meta.matchId);
    for (const meta of streamMeta.values()) if (meta.matchId && !meta.stoppedAt) ended.delete(meta.matchId);
    return ended;
  }

  // --- What is on ---

  /** The streams with a running receiver, or null when Restreamer does not say. */
  private running(): Promise<Set<string> | null> {
    if (!this.processes || Math.abs(Date.now() - this.processes.at) >= PROCESSES_MS) {
      const asked = restreamer.listManagedProcesses().then(
        (all) => new Set(all.filter((p) => p.state?.exec === "running").map((p) => p.config.id.replace(config.PROCESS_PREFIX, ""))),
        () => null,
      );
      const late = new Promise<null>((resolve) => { setTimeout(() => resolve(null), 4000).unref(); });
      this.processes = { at: Date.now(), running: Promise.race([asked, late]) };
    }
    return this.processes.running;
  }

  /** One match, however many cameras it has: the oldest with picture, kept for as long as it has any. */
  private async look(key: string, streams: Stream[]): Promise<OnAir | null> {
    const inOrder = [...streams].sort(([, a], [, b]) => a.createdAt.localeCompare(b.createdAt));
    const on = inOrder.filter(([, m]) => !m.stoppedAt);
    const since = (on[0] ?? inOrder[0])[1].createdAt;
    if (on.length === 0) {
      const over = inOrder.some(([, m]) => m.endedBy === "camera" && Date.now() - Date.parse(m.stoppedAt!) <= config.STOPPED_TTL_MS);
      return over ? { state: "ended", streamId: null, revision: null, period: null, since, known: true } : null;
    }

    const filming = on.filter(([, m]) => !m.pausedAt);
    const running = filming.length > 0 ? await this.running() : null;
    let unsure = false;
    const live = (await Promise.all(filming.map(async ([id, meta]) => {
      const picture = await this.relay.look(id, meta);
      unsure ||= picture?.fresh === null;
      return picture?.fresh && running?.has(id) !== false ? { id, meta, revision: picture.revision } : null;
    }))).filter((s) => s !== null);
    const kept = this.chosen.get(key);
    const shown = live.find((s) => s.id === kept) ?? live[0];
    if (shown) {
      this.chosen.set(key, shown.id);
      shown.meta.wasLive = true;
      return { state: "live", streamId: shown.id, revision: shown.revision, period: shown.meta.periodNumber, since, known: true };
    }

    const [, meta] = on.find(([id, m]) => m.pausedAt && id === kept) ?? on.find(([, m]) => m.pausedAt) ?? on.find(([id]) => id === kept) ?? on[0];
    if (meta.pausedAt) {
      return { state: meta.pauseType === "timeout" ? "timeout" : "period_break", streamId: null, revision: null, period: meta.periodNumber, since, known: true };
    }
    const resuming = !!meta.resumedAt && !meta.wasLive && Date.now() - Date.parse(meta.resumedAt) < RESUMING_MS;
    const started = meta.wasLive || meta.partNumber > 1 || this.chosen.has(key);
    return { state: started && !resuming && !unsure ? "interrupted" : "waiting", streamId: null, revision: null, period: meta.periodNumber, since, known: running !== null };
  }

  /** The team's broadcasts that its viewers may see. */
  private async shownOnAir(team: Team): Promise<{ on: TeamMatch; streams: Stream[] }[]> {
    const all = await this.onAirOf(team.id);
    const allowed = await Promise.all(all.map(({ on }) => this.isAllowed(team.id, on)));
    return all.filter((_, i) => allowed[i]);
  }

  private async present(team: Team, on: TeamMatch, now: OnAir): Promise<Broadcast> {
    return {
      id: broadcastIdOf(on.key),
      state: now.state,
      revision: now.revision,
      period: now.period,
      match: on.match || on.opponent ? matchInfo(on) : null,
      cover: await this.covers.forViewers(team.id, on.match?.id),
    };
  }

  /** "unknown" when the server has just started and cannot say that there is none. */
  async broadcast(team: Team, id: string): Promise<Broadcast | null | "unknown"> {
    const found = (await this.shownOnAir(team)).find(({ on }) => broadcastIdOf(on.key) === id);
    const now = found && (await this.look(found.on.key, found.streams));
    if (found && now) return this.present(team, found.on, now);
    return streamsKnown() ? null : "unknown";
  }

  /** The stream behind a broadcast's revision, or null when it is not what is shown now. */
  private async streamOf(team: Team, id: string, revision: string): Promise<Stream | null> {
    const found = (await this.shownOnAir(team)).find(({ on }) => broadcastIdOf(on.key) === id);
    if (!found) return null;
    const now = await this.look(found.on.key, found.streams);
    if (now?.streamId) return now.revision === revision ? found.streams.find(([s]) => s === now.streamId)! : null;
    // A short stop in the picture: the player goes on with what it has
    const kept = found.streams.find(([s, m]) => s === this.chosen.get(found.on.key) && !m.stoppedAt && !m.pausedAt);
    return kept && (await this.relay.look(...kept))?.revision === revision ? kept : null;
  }

  async playlist(team: Team, id: string, revision: string): Promise<string | null> {
    const stream = await this.streamOf(team, id, revision);
    return stream ? ((await this.relay.look(...stream))?.playlist ?? null) : null;
  }

  async segment(team: Team, id: string, revision: string, name: string): Promise<Buffer | null> {
    const stream = await this.streamOf(team, id, revision);
    return stream ? this.relay.segment(stream[0], revision, name) : null;
  }

  /**
   * A private stream for the club's own admin: the playlist with addresses of
   * ours, and its segments. Who asks is checked by the route.
   */
  async ownPlaylist(id: string, meta: StreamMeta): Promise<string | null> {
    const picture = await this.relay.look(id, meta);
    return picture && picture.playlist.replace(/^\d+\.ts$/gm, (name) => `live/${picture.revision}/${name}`);
  }

  ownSegment(id: string, revision: string, name: string): Promise<Buffer | null> {
    return this.relay.segment(id, revision, name);
  }

  /** A match's own id, for a report about its broadcast. */
  async matchIdOf(team: Team, broadcastId: string): Promise<string | undefined> {
    return (await this.shownOnAir(team)).find(({ on }) => broadcastIdOf(on.key) === broadcastId)?.on.match?.id;
  }

  // --- The team ---

  async teamState(team: Team, invitation: Invitation): Promise<object> {
    const [page, onAir, ended, upcoming] = await Promise.all([
      this.store.page(team.id),
      this.shownOnAir(team).then((all) => Promise.all(all.map(async ({ on, streams }) => ({ on, now: await this.look(on.key, streams) })))),
      this.endedMatches(),
      this.teamMatches(team.id, { from: clubDate() }),
    ]);
    const now = onAir
      .filter((b): b is { on: TeamMatch; now: OnAir } => b.now !== null)
      .sort((a, b) => RANK.indexOf(a.now.state) - RANK.indexOf(b.now.state) || a.now.since.localeCompare(b.now.since));
    const allowed = await Promise.all(upcoming.map((m) => this.isAllowed(team.id, m)));
    const { detail, ...about } = page.about ?? {};
    return {
      serverTime: new Date().toISOString(),
      team: {
        id: team.id,
        name: team.name,
        shortName: team.shortName,
        color: team.color,
        sport: clubManifest.sport?.id ?? null,
        detail: detail ?? null,
        hasLogo: !!team.logoUrl,
        logoVersion: team.logoUrl ? team.updatedAt : null,
      },
      about: Object.keys(about).length > 0 ? about : null,
      help: { contact: clubManifest.privacy.contact || null },
      invitation: { expiresAt: invitation.expiresAt },
      cover: await this.covers.forViewers(team.id),
      broadcast: now[0] ? await this.present(team, now[0].on, now[0].now) : null,
      broadcastKnown: streamsKnown() && now.every((b) => b.now.known),
      schedule: upcoming
        .filter((m, i) => allowed[i] && !ended.has(m.key))
        .slice(0, MAX_SCHEDULE)
        .map((m) => ({ id: broadcastIdOf(m.key), ...matchInfo(m), coverage: coverageOf(m) })),
    };
  }

  /** What was kept for a team that is no more: its pictures, texts and invitations. */
  async teamGone(teamId: string): Promise<void> {
    // The pictures first: while there is a page for the team, tidy() tries again
    await this.covers.forget(teamId);
    await this.store.invitations.update((all) => ({ value: all.filter((i) => i.teamId !== teamId), result: undefined }));
    await this.store.leaders.update((all) => ({
      value: all.map((l) => ({ ...l, teamIds: l.teamIds.filter((id) => id !== teamId) })),
      result: undefined,
    }));
  }
}

function keyOf(id: string, meta: StreamMeta): string {
  return meta.matchId ?? `stream-${id}`;
}

export function isActive(i: Invitation): boolean {
  return !i.revokedAt && Date.parse(i.expiresAt) > Date.now();
}

function matchInfo({ match, opponent }: TeamMatch): MatchInfo {
  return {
    opponent: opponent?.name ?? null,
    opponentShortName: opponent?.shortName ?? null,
    date: match?.date ?? null,
    time: match?.time ?? null,
    timeZone: TIME_ZONE,
    venue: match?.venue ?? null,
  };
}

/** The schedule says when a match is, not that a camera will be there. That, only a camera says. */
function coverageOf({ match }: TeamMatch): "planned" | "unconfirmed" | "not_live" {
  if (match?.notLive) return "not_live";
  return match && isAnnounced(match.id) ? "planned" : "unconfirmed";
}

let app: ViewerApp | null = null;
let storage: unknown;

/** The installation's viewer app, made when first asked for. */
export function viewerApp(): ViewerApp {
  if (!app || storage !== minio) {
    app?.central.stop();
    storage = minio;
    app = new ViewerApp();
  }
  return app;
}
