/**
 * What the viewer app needs to remember (docs: SportAlong's kontrakt-v1).
 * Who may watch a team and what may be shown of its matches is kept with the
 * teams and the matches themselves; everything else is here, in the club's own
 * storage under config/. No secret of an invitation and no leader's code is
 * ever stored, and nothing about a viewer or a phone.
 */
import crypto from "node:crypto";
import type { JsonStorage } from "../pending-clips.js";
import { CachedFile } from "./cached-file.js";

export type InvitationModel = "guest" | "account" | "off";

export interface Installation {
  id: string;
  /** Proves to the central that this is the same installation. Nowhere else. */
  secret: string;
  invitationModel: InvitationModel;
}

export interface Invitation {
  id: string;
  teamId: string;
  createdAt: string;
  createdBy: string;
  expiresAt: string;
  revokedAt?: string;
}

export interface Leader {
  id: string;
  name: string;
  teamIds: string[];
  codeHash: string;
  createdAt: string;
}

export interface About {
  description?: { sv?: string; en?: string };
  contact?: string;
  venue?: string;
  website?: string;
  detail?: string;
}

export type CoverChoice = { kind: "image"; coverId: string } | { kind: "library"; libraryId: string } | { kind: "badge" };

export interface StoredCover {
  id: string;
  /** Only for this match. */
  matchId?: string;
  createdAt: string;
  createdBy: string;
  /** Who said that the club may use the picture, and when. */
  rightsConfirmedAt: string;
  publishedAt?: string;
  expiresAt?: string;
  focusX: number;
  focusY: number;
}

export interface TeamPage {
  about?: About;
  choice?: CoverChoice;
  covers?: StoredCover[];
}

export interface LogEntry {
  at: string;
  /** "admin", or the leader's name. */
  by: string;
  action: string;
  teamId?: string;
  matchId?: string;
  from?: string | null;
  to?: string | null;
}

export const REPORT_KINDS = ["problem", "privacy", "other"] as const;
export interface Report {
  id: string;
  at: string;
  teamId: string;
  kind: (typeof REPORT_KINDS)[number];
  message?: string;
  matchId?: string;
}

export const INSTALLATION_KEY = "config/viewer-app.json";
const MAX_LOG = 500;
const MAX_REPORTS = 200;
/** One team's viewers must not push out what the others have said. */
const MAX_REPORTS_PER_TEAM = 50;
const REPORT_MS = 30 * 24 * 60 * 60 * 1000;

const fresh = (all: Report[]) => all.filter((r) => Date.now() - Date.parse(r.at) < REPORT_MS);

export class ViewerStore {
  private readonly installationFile: CachedFile<Installation | null>;
  readonly invitations: CachedFile<Invitation[]>;
  readonly leaders: CachedFile<Leader[]>;
  readonly pages: CachedFile<Record<string, TeamPage>>;
  private readonly logFile: CachedFile<LogEntry[]>;
  private readonly reportFile: CachedFile<Report[]>;

  constructor(storage: () => JsonStorage) {
    this.installationFile = new CachedFile(storage, INSTALLATION_KEY, () => null);
    this.invitations = new CachedFile(storage, "config/viewer-invitations.json", () => []);
    this.leaders = new CachedFile(storage, "config/viewer-leaders.json", () => []);
    this.pages = new CachedFile(storage, "config/viewer-teams.json", () => ({}));
    this.logFile = new CachedFile(storage, "config/viewer-log.json", () => []);
    this.reportFile = new CachedFile(storage, "config/viewer-reports.json", () => []);
  }

  /**
   * Who this installation is to the central. Made once, and stored before it is
   * ever used: a registration tried again is always the same one.
   */
  async installation(): Promise<Installation> {
    const known = await this.installationFile.read();
    if (known) return known;
    return (await this.installationFile.update((now) => {
      if (now) return false;
      const made: Installation = { id: crypto.randomUUID(), secret: crypto.randomBytes(32).toString("hex"), invitationModel: "off" };
      return { value: made, result: made };
    })) ?? (await this.installationFile.read())!;
  }

  async setInvitationModel(invitationModel: InvitationModel): Promise<void> {
    const { id, secret } = await this.installation();
    await this.installationFile.update(() => ({ value: { id, secret, invitationModel }, result: undefined }));
  }

  async page(teamId: string): Promise<TeamPage> {
    const pages = await this.pages.read();
    return Object.hasOwn(pages, teamId) ? pages[teamId] : {};
  }

  /** Change a team's page. `change` returns null to leave it as it is. */
  async updatePage(teamId: string, change: (page: TeamPage) => TeamPage | null): Promise<void> {
    await this.pages.update((all) => {
      const next = change(Object.hasOwn(all, teamId) ? all[teamId] : {});
      return next ? { value: { ...all, [teamId]: next }, result: undefined } : false;
    });
  }

  // --- The log ---

  async log(entry: Omit<LogEntry, "at">): Promise<void> {
    await this.logFile.update((all) => ({
      value: [...all, { at: new Date().toISOString(), ...entry }].slice(-MAX_LOG),
      result: undefined,
    }));
  }

  /** Newest first. */
  async readLog(): Promise<LogEntry[]> {
    return [...(await this.logFile.read())].reverse();
  }

  // --- Reports ---

  async addReport(report: Omit<Report, "id" | "at">): Promise<void> {
    await this.reportFile.update((all) => {
      const others = fresh(all);
      const own = others.filter((r) => r.teamId === report.teamId);
      const drop = own.length >= MAX_REPORTS_PER_TEAM ? own[0] : undefined;
      const next: Report = { id: crypto.randomUUID(), at: new Date().toISOString(), ...report };
      return { value: [...others.filter((r) => r !== drop), next].slice(-MAX_REPORTS), result: undefined };
    });
  }

  /** Newest first, none older than thirty days. */
  async reports(): Promise<Report[]> {
    return fresh(await this.reportFile.read()).reverse();
  }

  async removeReport(id: string): Promise<void> {
    await this.reportFile.update((all) => ({ value: fresh(all).filter((r) => r.id !== id), result: undefined }));
  }

  /** Really delete what has been kept long enough, also when nobody reads it. */
  async sweepReports(): Promise<void> {
    await this.reportFile.update((all) => {
      const kept = fresh(all);
      return kept.length === all.length ? false : { value: kept, result: undefined };
    });
  }
}
