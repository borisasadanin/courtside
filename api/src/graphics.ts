import { randomUUID } from "node:crypto";
import { GRAPHIC_VERSION, THEMES } from "../../web/modules/graphic-catalog.js";
import { clubDate, isMatchDate } from "./matches.js";

export { GRAPHIC_VERSION, THEMES };

export type GraphicLayout = "corner" | "right";
export type GraphicChoice = { theme: string; version: string; periodCard?: true; layout?: "right"; cameraControlled?: true };
export type GraphicSource = "match" | "team-interval" | "team-default" | "club-interval" | "club-default" | "standard";
export type GraphicInterval = { id: string; theme: string; from: string; to: string };
export type GraphicOwner = { theme: string | null; intervals: GraphicInterval[] };
export interface GraphicSettings {
  club: GraphicOwner;
  teams: Record<string, GraphicOwner>;
  matches: Record<string, string>;
  periodCard?: boolean;
  layout?: GraphicLayout;
}

export const GRAPHICS_KEY = "config/graphics.json";
const inherited: GraphicOwner = { theme: null, intervals: [] };
const empty: GraphicSettings = { club: inherited, teams: {}, matches: {} };

function isTheme(theme: unknown): theme is string {
  return typeof theme === "string" && THEMES.some((allowed) => allowed.id === theme);
}

export function checkedTheme(theme: unknown): string | null {
  if (theme === null || isTheme(theme)) return theme;
  throw new GraphicError("invalid_theme", "Välj ett tema i listan eller Ärv.");
}

export function checkedDate(date: unknown): string {
  if (isMatchDate(date)) return date;
  throw new GraphicError("invalid_date", "Välj ett giltigt datum (ÅÅÅÅ-MM-DD).");
}

/** A missing choice belongs to an older recording. Keep explicit versions even after upgrades. */
export function savedGraphics(choice?: GraphicChoice): GraphicChoice {
  return choice ? {
    theme: choice.theme, version: choice.version,
    ...(choice.cameraControlled === true && { cameraControlled: true }),
    ...(choice.periodCard === true && { periodCard: true }),
    ...(choice.layout === "right" && { layout: choice.layout }),
  } : { theme: "standard", version: GRAPHIC_VERSION };
}

interface GraphicContext {
  match?: { id: string; date: string } | null;
  teamId?: string | null;
  at: Date;
  /** Override the saved match choice when previewing a change, also when switching to Ärv. */
  matchTheme?: string | null;
}

export function resolveGraphics(settings: GraphicSettings, { match, teamId, at, matchTheme }: GraphicContext):
  GraphicChoice & { source: GraphicSource; ruleId?: string; date: string } {
  const date = match?.date ?? clubDate(at);
  const team = teamId && Object.hasOwn(settings.teams, teamId) ? settings.teams[teamId] : undefined;
  const matchChoice = matchTheme !== undefined ? matchTheme
    : match && Object.hasOwn(settings.matches, match.id) ? settings.matches[match.id] : undefined;
  const during = (owner?: GraphicOwner) => owner?.intervals.find((rule) => rule.from <= date && date <= rule.to);
  const found = (theme: string, source: GraphicSource, ruleId?: string) => ({
    theme, version: GRAPHIC_VERSION, date, source, ...(ruleId && { ruleId }),
    ...(settings.periodCard === true && { periodCard: true as const }),
    ...(settings.layout === "right" && { layout: settings.layout }),
  });
  const teamInterval = during(team);
  const clubInterval = during(settings.club);

  if (isTheme(matchChoice)) return found(matchChoice, "match");
  if (teamInterval && isTheme(teamInterval.theme)) return found(teamInterval.theme, "team-interval", teamInterval.id);
  if (isTheme(team?.theme)) return found(team.theme, "team-default");
  if (clubInterval && isTheme(clubInterval.theme)) return found(clubInterval.theme, "club-interval", clubInterval.id);
  if (isTheme(settings.club.theme)) return found(settings.club.theme, "club-default");
  return found("standard", "standard");
}

type WithGraphics = { createdAt: string; graphics?: GraphicChoice };

/** All the cameras of an already started match use the first camera's choice. */
export function firstGraphics(recordings: WithGraphics[]): GraphicChoice | undefined {
  const first = recordings.reduce<WithGraphics | undefined>(
    (earliest, r) => !earliest || r.createdAt < earliest.createdAt ? r : earliest, undefined,
  );
  return first && savedGraphics(first.graphics);
}

export class GraphicError extends Error {
  constructor(readonly code: string, message: string, readonly status = 400) {
    super(message);
  }
}

type GraphicsStorage = {
  readFileIfExists(key: string): Promise<string | null>;
  uploadBuffer(key: string, body: string, contentType: string): Promise<unknown>;
};

type Check = () => Promise<unknown>;
type IntervalInput = { theme?: unknown; from?: unknown; to?: unknown };

function overlaps(a: GraphicInterval, b: GraphicInterval): boolean {
  return a.from <= b.to && b.from <= a.to;
}

function sameInterval(a: GraphicInterval, b: GraphicInterval): boolean {
  return a.from === b.from && a.to === b.to && a.theme === b.theme;
}

function validateInterval(input: IntervalInput, id: string, rules: GraphicInterval[]): GraphicInterval {
  if (!isTheme(input.theme)) throw new GraphicError("invalid_theme", "Välj ett tema i listan.");
  const rule: GraphicInterval = { id, theme: input.theme, from: checkedDate(input.from), to: checkedDate(input.to) };
  if (rule.from > rule.to) throw new GraphicError("invalid_interval", "Slutdatum får inte vara före startdatum.");
  if (rules.some((r) => r.id !== id && overlaps(r, rule))) {
    throw new GraphicError("overlapping_interval", "Datumen överlappar en annan regel för samma klubb eller lag.", 409);
  }
  return rule;
}

/** Choices in the installation's own MinIO, with one writer at a time as in the team registry. */
export class GraphicsSettingsStore {
  private queue: Promise<unknown> = Promise.resolve();
  private loading?: Promise<GraphicSettings>;
  private settings?: GraphicSettings;

  constructor(private readonly storage: GraphicsStorage) {}

  async read(): Promise<GraphicSettings> {
    if (this.settings) return this.settings;
    this.loading ??= this.storage.readFileIfExists(GRAPHICS_KEY).then((raw) => {
      this.settings = raw ? JSON.parse(raw) as GraphicSettings : empty;
      return this.settings;
    }).finally(() => { this.loading = undefined; });
    return this.loading;
  }

  /** Serialize publication of a stream's locked choice with admin edits, without blocking on failed reads. */
  atStart<T>(start: (settings: GraphicSettings) => T, onReadError: (err: unknown) => void): Promise<T> {
    return this.exclusive(async () => start(await this.read().catch((err) => {
      onReadError(err);
      return empty;
    })));
  }

  async setPeriodCard(enabled: boolean): Promise<void> {
    return this.exclusive(async () => {
      const before = await this.read();
      await this.save({ ...before, periodCard: enabled });
    });
  }

  async setLayout(layout: GraphicLayout): Promise<void> {
    return this.exclusive(async () => {
      const before = await this.read();
      await this.save({ ...before, layout });
    });
  }

  async setDefault(teamId: string | null, theme: unknown, check: Check): Promise<string | null> {
    const chosen = checkedTheme(theme);
    return this.editOwner(teamId, check, (owner) => [{ ...owner, theme: chosen }, chosen]);
  }

  async setInterval(teamId: string | null, input: IntervalInput, check: Check, intervalId?: string): Promise<GraphicInterval> {
    return this.editOwner(teamId, check, (owner) => {
      if (intervalId && !owner.intervals.some((rule) => rule.id === intervalId)) throw intervalNotFound();
      const rule = validateInterval(input, intervalId ?? randomUUID(), owner.intervals);
      return [{ ...owner, intervals: [...owner.intervals.filter((r) => r.id !== rule.id), rule] }, rule];
    });
  }

  async removeInterval(teamId: string | null, intervalId: string, check: Check): Promise<void> {
    return this.editOwner(teamId, check, (owner) => {
      const intervals = owner.intervals.filter((rule) => rule.id !== intervalId);
      if (intervals.length === owner.intervals.length) throw intervalNotFound();
      return [{ ...owner, intervals }, undefined];
    });
  }

  async setMatchTheme(matchId: string, theme: unknown, check: Check): Promise<string | null> {
    const chosen = checkedTheme(theme);
    return this.exclusive(async () => {
      await check();
      const before = await this.read();
      const matches = { ...before.matches };
      if (chosen === null) delete matches[matchId];
      else matches[matchId] = chosen;
      await this.save({ ...before, matches });
      return chosen;
    });
  }

  /**
   * Drop a removed team's choices. On merge, keep the target's choices and
   * move compatible ones. Require an explicit admin decision on conflicts.
   */
  updateTeam<T>(dropId: string, keepId: string | null, updateRegistry: () => Promise<T>): Promise<T> {
    return this.exclusive(async () => {
      const before = await this.read();
      const from = Object.hasOwn(before.teams, dropId) ? before.teams[dropId] : undefined;
      if (!from || dropId === keepId) return updateRegistry();
      const teams = { ...before.teams };
      delete teams[dropId];
      if (keepId) {
        const to = Object.hasOwn(teams, keepId) ? teams[keepId] : inherited;
        if ((to.theme && from.theme && to.theme !== from.theme) || from.intervals.some(
          (rule) => to.intervals.some((kept) => overlaps(kept, rule) && !sameInterval(kept, rule)),
        )) {
          throw new GraphicError("graphics_merge_conflict", "Lagen har olika standardteman eller överlappande grafikregler. Justera dem före sammanslagningen.", 409);
        }
        teams[keepId] = {
          theme: to.theme ?? from.theme,
          intervals: [...to.intervals, ...from.intervals.filter((rule) => !to.intervals.some((kept) => sameInterval(kept, rule)))],
        };
      }

      const next = { ...before, teams };
      await this.write(next);
      let result: T;
      try {
        result = await updateRegistry();
      } catch (err) {
        await this.write(before);
        throw err;
      }
      this.settings = next;
      return result;
    });
  }

  private async editOwner<T>(teamId: string | null, check: Check, edit: (owner: GraphicOwner) => [GraphicOwner, T]): Promise<T> {
    return this.exclusive(async () => {
      await check();
      const before = await this.read();
      const current = teamId && Object.hasOwn(before.teams, teamId) ? before.teams[teamId] : inherited;
      const [owner, result] = edit(teamId ? current : before.club);
      if (teamId) {
        const teams = { ...before.teams };
        if (owner.theme || owner.intervals.length) teams[teamId] = owner;
        else delete teams[teamId];
        await this.save({ ...before, teams });
      } else {
        await this.save({ ...before, club: owner });
      }
      return result;
    });
  }

  private exclusive<T>(run: () => Promise<T>): Promise<T> {
    const next = this.queue.then(run);
    this.queue = next.catch(() => {});
    return next;
  }

  private async save(settings: GraphicSettings): Promise<void> {
    await this.write(settings);
    this.settings = settings;
  }

  private async write(settings: GraphicSettings): Promise<void> {
    await this.storage.uploadBuffer(GRAPHICS_KEY, JSON.stringify(settings, null, 2), "application/json");
  }
}

function intervalNotFound(): GraphicError {
  return new GraphicError("interval_not_found", "Datumregeln finns inte.", 404);
}
