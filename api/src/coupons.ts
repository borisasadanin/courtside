/**
 * Coupons (#207): one viewer's fetched copy of a sponsor's offer.
 *
 * The server holds the coupon and the viewer's browser holds the link to it,
 * so no sign-in is needed. A coupon is a file in the club's storage:
 *
 *   coupons/<id>.json
 *
 * Its id is 128 random bits: whoever has the link has the coupon, and nobody
 * can guess one. It carries a copy of the offer as it was when fetched: an
 * end time changed later applies to new coupons only. It holds nothing about
 * the viewer: no name, no address, no viewer id.
 *
 * Kept until 24 hours after its end time (#221); then it becomes a row in
 * the sponsor's coupon log (coupon-log.ts) and the file is deleted.
 */
import crypto from "node:crypto";
import type { OfferRedeem } from "./offers.js";
import type { StatMode } from "./sponsor-stats.js";

export const COUPONS_PREFIX = "coupons/";
/** How long a coupon is kept after its end time. */
export const KEEP_AFTER_END_MS = 24 * 60 * 60 * 1000;
/** A coupon id: 22 characters of base64url. */
export const COUPON_ID = /^[A-Za-z0-9_-]{22}$/;

/** Where a coupon was fetched: one of the match's moments, or the sponsor page. */
export const OFFER_SURFACES = ["p1", "p2", "p3", "ot", "end", "waiting", "sponsor-page"] as const;
export type OfferSurface = (typeof OFFER_SURFACES)[number];

export function isOfferSurface(value: unknown): value is OfferSurface {
  return typeof value === "string" && (OFFER_SURFACES as readonly string[]).includes(value);
}

export interface Coupon {
  id: string;
  sponsorId: string;
  sponsorName: string;
  text: string;
  code?: string;
  url?: string;
  endsAt: string;
  redeem: OfferRedeem;
  /** The match it was fetched in, as the counts know it. Absent on the sponsor page. */
  match?: { key: string; name?: string; date: string; matchId?: string; homeTeam?: string; awayTeam?: string };
  surface: OfferSurface;
  mode: StatMode;
  fetchedAt: string;
  redeemedAt?: string;
}

export interface CouponStorage {
  readFileIfExists(key: string): Promise<string | null>;
  uploadBuffer(key: string, body: Buffer | string, contentType: string): Promise<void>;
  deleteObject(key: string): Promise<void>;
  listKeys(prefix: string): Promise<string[]>;
}

/** A refused redeem: 409 already redeemed, 410 expired, 400 show-only. */
export class CouponError extends Error {
  constructor(message: string, readonly status: number, readonly code: string) {
    super(message);
  }
}

export function couponKey(id: string): string {
  return `${COUPONS_PREFIX}${id}.json`;
}

export function newCouponId(): string {
  return crypto.randomBytes(16).toString("base64url");
}

export function isExpired(c: Pick<Coupon, "endsAt">, now = Date.now()): boolean {
  return now >= Date.parse(c.endsAt);
}

export class CouponStore {
  /** Redeems of one coupon run one at a time, so two taps give one redeem. */
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(private readonly storage: CouponStorage, private readonly now: () => number = Date.now) {}

  async create(fields: Omit<Coupon, "id" | "fetchedAt">): Promise<Coupon> {
    const coupon: Coupon = { id: newCouponId(), ...fields, fetchedAt: new Date(this.now()).toISOString() };
    await this.storage.uploadBuffer(couponKey(coupon.id), JSON.stringify(coupon), "application/json");
    return coupon;
  }

  async get(id: string): Promise<Coupon | null> {
    if (!COUPON_ID.test(id)) return null;
    const raw = await this.storage.readFileIfExists(couponKey(id));
    if (!raw) return null;
    try {
      const c = JSON.parse(raw) as Coupon;
      return c && c.id === id ? c : null;
    } catch {
      return null;
    }
  }

  /** Mark it redeemed. Throws CouponError when it cannot be. */
  async markRedeemed(id: string): Promise<Coupon> {
    return this.locked(id, async () => {
      const c = await this.get(id);
      if (!c) throw new CouponError("Kupongen finns inte.", 404, "not_found");
      if (c.redeem === "show") throw new CouponError("Den här kupongen visas bara, den löses inte in.", 400, "show_only");
      if (c.redeemedAt) throw new CouponError("Kupongen är redan inlöst.", 409, "redeemed");
      if (isExpired(c, this.now())) throw new CouponError("Kupongen har gått ut.", 410, "expired");
      const next: Coupon = { ...c, redeemedAt: new Date(this.now()).toISOString() };
      await this.storage.uploadBuffer(couponKey(id), JSON.stringify(next), "application/json");
      return next;
    });
  }

  /** Every coupon there is. For the sweep and the report: a club has hundreds, not millions. */
  async all(): Promise<Coupon[]> {
    const keys = (await this.storage.listKeys(COUPONS_PREFIX)).filter((k) => k.endsWith(".json"));
    const out: Coupon[] = [];
    for (const key of keys) {
      const raw = await this.storage.readFileIfExists(key).catch(() => null);
      if (!raw) continue;
      try {
        out.push(JSON.parse(raw) as Coupon);
      } catch { /* a broken file is left for the sweep to skip */ }
    }
    return out;
  }

  async remove(id: string): Promise<void> {
    await this.storage.deleteObject(couponKey(id));
  }

  private locked<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(id) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.catch(() => {});
    this.locks.set(id, tail);
    tail.then(() => {
      if (this.locks.get(id) === tail) this.locks.delete(id);
    });
    return run;
  }
}
