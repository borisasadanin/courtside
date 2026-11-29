/**
 * The coupon log (#221): how each coupon was used, kept with the sponsor
 * statistics after the coupon itself is gone.
 *
 * A coupon is kept until 24 hours after its end time. Then it becomes a row
 * here and its file is deleted. A row has no coupon id and nothing that ties
 * it to a browser: the offer, the match, the surface, when it was fetched and
 * when it was redeemed.
 *
 *   stats/coupons/<season>/<sponsorId>.json
 *
 * One file per sponsor and season, like the report reads it. The season is
 * the match's (or, on the sponsor page, the day it was fetched), with the
 * admin's season start, as for the other counts.
 */
import { KEEP_AFTER_END_MS, type Coupon, type CouponStore } from "./coupons.js";
import { seasonOf, type StatMode } from "./sponsor-stats.js";

export const COUPON_LOG_PREFIX = "stats/coupons/";

export interface CouponLogRow {
  text: string;
  match?: { key: string; name?: string; date: string };
  surface: string;
  mode: StatMode;
  fetchedAt: string;
  redeemedAt?: string;
}

export interface CouponLogFile {
  version: 1;
  sponsorId: string;
  rows: CouponLogRow[];
}

export interface LogStorage {
  readFileIfExists(key: string): Promise<string | null>;
  uploadBuffer(key: string, body: Buffer | string, contentType: string): Promise<void>;
}

export function couponLogKey(season: string, sponsorId: string): string {
  return `${COUPON_LOG_PREFIX}${season}/${sponsorId}.json`;
}

/** The day a coupon belongs to: its match's, or the day it was fetched. */
export function couponDate(c: Pick<Coupon, "match" | "fetchedAt">, toClubDate: (d: Date) => string): string {
  return c.match?.date ?? toClubDate(new Date(c.fetchedAt));
}

export function logRowOf(c: Coupon): CouponLogRow {
  return {
    text: c.text,
    ...(c.match && { match: { key: c.match.key, ...(c.match.name && { name: c.match.name }), date: c.match.date } }),
    surface: c.surface,
    mode: c.mode,
    fetchedAt: c.fetchedAt,
    ...(c.redeemedAt && { redeemedAt: c.redeemedAt }),
  };
}

export async function readCouponLog(storage: Pick<LogStorage, "readFileIfExists">, season: string, sponsorId: string): Promise<CouponLogRow[]> {
  const raw = await storage.readFileIfExists(couponLogKey(season, sponsorId)).catch(() => null);
  if (!raw) return [];
  try {
    const f = JSON.parse(raw) as Partial<CouponLogFile>;
    return Array.isArray(f.rows) ? f.rows : [];
  } catch {
    return [];
  }
}

/**
 * Move every coupon past its 24 hours into the log, then delete it. A row is
 * written before its coupon is deleted, so a failure keeps the coupon for the
 * next sweep rather than losing it. Returns how many were moved.
 */
export async function sweepCoupons(opts: {
  store: CouponStore;
  storage: LogStorage;
  seasonStart: () => string | null | undefined;
  toClubDate: (d: Date) => string;
  now?: number;
}): Promise<number> {
  const now = opts.now ?? Date.now();
  const due = (await opts.store.all()).filter((c) => c && typeof c.endsAt === "string" && now >= Date.parse(c.endsAt) + KEEP_AFTER_END_MS);
  if (due.length === 0) return 0;

  const groups = new Map<string, Coupon[]>();
  for (const c of due) {
    const key = couponLogKey(seasonOf(couponDate(c, opts.toClubDate), opts.seasonStart()), c.sponsorId);
    groups.set(key, [...(groups.get(key) ?? []), c]);
  }

  let moved = 0;
  for (const [key, list] of groups) {
    const raw = await opts.storage.readFileIfExists(key);
    let rows: CouponLogRow[] = [];
    if (raw) {
      try {
        rows = (JSON.parse(raw) as CouponLogFile).rows ?? [];
      } catch {
        // An unreadable log is not overwritten with less: these coupons wait.
        continue;
      }
    }
    const file: CouponLogFile = { version: 1, sponsorId: list[0].sponsorId, rows: [...rows, ...list.map(logRowOf)] };
    await opts.storage.uploadBuffer(key, JSON.stringify(file, null, 2), "application/json");
    for (const c of list) {
      await opts.store.remove(c.id).catch(() => {});
      moved++;
    }
  }
  return moved;
}
