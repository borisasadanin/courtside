/**
 * Covers in the viewer app: a team's own photos, SportAlong's library and the
 * club badge (contract section 5). An uploaded photo is written anew by
 * ffmpeg, so where and with what it was taken never reaches storage. It lies
 * under config/, which the club's website cannot hand out.
 */
import crypto from "node:crypto";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { clubManifest } from "../club-config.js";
import { runFfmpeg } from "../sponsor-logo.js";
import { clubDate, type MatchSummary } from "../matches.js";
import { matches, minio } from "../state.js";
import type { StoredCover, TeamPage, ViewerStore } from "./store.js";

/** The same from src/viewer-app and from dist/viewer-app. */
const LIBRARY = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "assets", "viewer-library");
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_WIDTH = 1600;
const MAX_COVERS = 50;
const DAY_MS = 24 * 60 * 60 * 1000;
/** A match's picture is deleted this many days after the match, or after it was published when the match has no date any more. */
const MATCH_COVER_DAYS = 7;
const UNDATED_DAYS = 30;

/** What a cover looks like to a viewer. */
export type Cover = { kind: "image"; id: string; focusX: number; focusY: number; label: "ai" | null } | { kind: "badge" };
export const BADGE: Cover = { kind: "badge" };

interface LibraryItem {
  id: string;
  file: string;
  sport: string;
  label: "ai" | null;
  description: { sv: string; en: string };
  source: string;
  reviewed: string;
}

let library: LibraryItem[] | null = null;
export function libraryItems(): LibraryItem[] {
  library ??= JSON.parse(readFileSync(join(LIBRARY, "library.json"), "utf8")) as LibraryItem[];
  return library;
}

export async function libraryImage(id: string): Promise<Buffer | null> {
  const item = libraryItems().find((l) => l.id === id);
  return item ? readFile(join(LIBRARY, item.file)) : null;
}

/** A refused picture, with the text for whoever uploads it. */
export class CoverError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/** The kind of picture by its first bytes, as ffmpeg's reader for it: nothing else is ever tried. */
function readerFor(bytes: Buffer): string | null {
  if (bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return "jpeg_pipe";
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png_pipe";
  if (bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP") return "webp_pipe";
  return null;
}

/** A JPEG of at most 1 600 px across, with nothing in it but the picture. */
export async function cleanPicture(dataUrl: unknown): Promise<Buffer> {
  const wrong = () => new CoverError(400, "Bilden gick inte att läsa. Välj en JPG, PNG eller WebP.");
  const match = typeof dataUrl === "string" ? /^data:image\/(?:jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl) : null;
  if (!match) throw wrong();
  const bytes = Buffer.from(match[1], "base64");
  if (bytes.length > MAX_BYTES) throw new CoverError(413, "Bilden är för stor. Den får vara högst 8 MB.");
  const reader = readerFor(bytes);
  if (!reader) throw wrong();
  try {
    return await runFfmpeg(bytes, "out.jpg", (input, output) => [
      "-hide_banner", "-loglevel", "error", "-y",
      "-f", reader, "-i", input,
      "-map", "0:v:0", "-map_metadata", "-1",
      "-vf", `scale=w='min(${MAX_WIDTH},iw)':h=-2,format=yuvj420p`,
      "-frames:v", "1", "-c:v", "mjpeg", "-q:v", "4",
      output,
    ]);
  } catch {
    throw wrong();
  }
}

const key = (teamId: string, id: string) => `config/viewer-covers/${teamId}/${id}.jpg`;

/** Published, and not past the day the team set. A match's picture also ends with the match: Covers.isShown. */
export const isPublished = (c: StoredCover) => !!c.publishedAt && !(c.expiresAt && Date.parse(c.expiresAt) <= Date.now());

export class Covers {
  constructor(private readonly store: ViewerStore) {}

  /**
   * When a match's own picture stops being shown and when it is deleted. It is
   * for the match: viewers get it until the day is over, in the club's time.
   */
  async lifeOf(c: StoredCover): Promise<{ match: MatchSummary | null; over: boolean; removeOn: string; old: boolean } | null> {
    if (!c.matchId) return null;
    const match = await matches.summary(c.matchId);
    const today = clubDate();
    const removeOn = match
      ? new Date(Date.parse(`${match.date}T00:00:00Z`) + MATCH_COVER_DAYS * DAY_MS).toISOString().slice(0, 10)
      : clubDate(new Date(Date.parse(c.publishedAt ?? c.createdAt) + UNDATED_DAYS * DAY_MS));
    const old = today >= removeOn;
    return { match, over: match ? today > match.date : old, removeOn, old };
  }

  /** Whether viewers may get a picture now. */
  async isShown(c: StoredCover): Promise<boolean> {
    return isPublished(c) && !(await this.lifeOf(c))?.over;
  }

  /** Delete the pictures of matches played long enough ago. */
  async removeOld(teamId: string): Promise<void> {
    for (const c of (await this.store.page(teamId)).covers ?? []) {
      if ((await this.lifeOf(c))?.old) await this.remove(teamId, c.id);
    }
  }

  /** Stored first and listed after, so a failure on the way leaves every cover there was as it was. */
  async add(teamId: string, dataUrl: unknown, info: Pick<StoredCover, "createdBy" | "focusX" | "focusY" | "matchId" | "expiresAt">): Promise<StoredCover> {
    const full = () => new CoverError(409, `Laget har redan ${MAX_COVERS} bilder. Ta bort någon först.`);
    if (((await this.store.page(teamId)).covers ?? []).length >= MAX_COVERS) throw full();
    const picture = await cleanPicture(dataUrl);
    const now = new Date().toISOString();
    const cover: StoredCover = { id: crypto.randomUUID(), createdAt: now, rightsConfirmedAt: now, ...info };
    await minio.uploadBuffer(key(teamId, cover.id), picture, "image/jpeg");
    try {
      await this.store.updatePage(teamId, (p) => ({ ...p, covers: [...(p.covers ?? []), cover] }));
    } catch (err) {
      await minio.deleteObject(key(teamId, cover.id)).catch(() => {});
      throw err;
    }
    return cover;
  }

  async change(teamId: string, id: string, update: Partial<StoredCover>): Promise<StoredCover | null> {
    let changed: StoredCover | null = null;
    await this.store.updatePage(teamId, (p) => {
      const now = p.covers?.find((c) => c.id === id);
      if (!now) return null;
      changed = { ...now, ...update };
      return { ...p, covers: p.covers!.map((c) => (c.id === id ? changed! : c)) };
    });
    return changed;
  }

  /** The file first: should that fail, the picture is still listed and can be removed again. */
  async remove(teamId: string, id: string): Promise<boolean> {
    if (!(await this.store.page(teamId)).covers?.some((c) => c.id === id)) return false;
    await minio.deleteObject(key(teamId, id));
    await this.store.updatePage(teamId, (p) => {
      if (!p.covers) return null;
      const next: TeamPage = { ...p, covers: p.covers.filter((c) => c.id !== id) };
      if (next.choice?.kind === "image" && next.choice.coverId === id) delete next.choice;
      return next;
    });
    return true;
  }

  image(teamId: string, id: string): Promise<Buffer> {
    return minio.downloadBuffer(key(teamId, id));
  }

  /** The published picture of a match's own. The newest, when there are several. */
  async ofMatch(teamId: string, matchId: string): Promise<StoredCover | undefined> {
    const newest = ((await this.store.page(teamId)).covers ?? [])
      .filter((c) => c.matchId === matchId && isPublished(c))
      .sort((a, b) => b.publishedAt!.localeCompare(a.publishedAt!))[0];
    return newest && (await this.isShown(newest)) ? newest : undefined;
  }

  /** The match's own picture, what the team has chosen, the library, the badge. A team that wants only its badge gets only that. */
  async forViewers(teamId: string, matchId?: string): Promise<Cover> {
    const { choice, covers = [] } = await this.store.page(teamId);
    if (choice?.kind === "badge") return BADGE;
    const own = (matchId && (await this.ofMatch(teamId, matchId)))
      || (choice?.kind === "image" && covers.find((c) => c.id === choice.coverId && !c.matchId && isPublished(c)));
    if (own) return { kind: "image", id: own.id, focusX: own.focusX, focusY: own.focusY, label: null };
    const picked = (choice?.kind === "library" && libraryItems().find((l) => l.id === choice.libraryId))
      || libraryItems().find((l) => l.sport === clubManifest.sport?.id);
    return picked ? { kind: "image", id: picked.id, focusX: 0.5, focusY: 0.5, label: picked.label } : BADGE;
  }

  /** Everything of a team that is no more. The files first, as in remove(). */
  async forget(teamId: string): Promise<void> {
    await minio.deletePrefix(`config/viewer-covers/${teamId}/`);
    await this.store.pages.update(({ [teamId]: gone, ...rest }) => (gone ? { value: rest, result: undefined } : false));
  }
}
