/**
 * Sponsor offers (#202): a time-limited offer a sponsor gives the viewers,
 * fetched as a coupon (coupons.ts) and shown in the shop.
 *
 * The offer lives on its sponsor in config/sponsors.json (sponsors.ts). This
 * module holds what it is and the rules about it, pure and without storage:
 *
 *   - checkOffer / checkAddon: what the admin sends, checked (#203, #204)
 *   - offerAllowed: which fetch modes the sponsor's package or add-on gives (#204)
 *   - offerFetchable: whether a coupon can be fetched here and now (#205)
 *
 * Fetch modes, chosen by the admin:
 *
 *   match     during the match: live, from the start to the final whistle
 *   matchday  the match's day: live and replays the same calendar day
 *   ongoing   until the admin switches it off: live, replays and the sponsor page
 *
 * The button and the QR code go 30 minutes before the end time, so nobody
 * fetches a coupon that runs out on the way to the shop.
 */
import type { Sponsor, SponsorSettings } from "./sponsors.js";

export const OFFER_FETCH = ["match", "matchday", "ongoing"] as const;
export type OfferFetch = (typeof OFFER_FETCH)[number];

export const OFFER_REDEEM = ["staff", "show"] as const;
export type OfferRedeem = (typeof OFFER_REDEEM)[number];

/** How long before the end time a coupon can no longer be fetched. */
export const FETCH_MARGIN_MS = 30 * 60 * 1000;
/**
 * The end clips play just after the final whistle: an offer fetched "during
 * the match" can still be fetched this long after the stream stopped.
 */
export const AFTER_WHISTLE_MS = 15 * 60 * 1000;

export const MAX_OFFER_TEXT = 120;
export const MAX_OFFER_CODE = 30;

/** A sponsor's offer (#203). One per sponsor. */
export interface SponsorOffer {
  text: string;
  /** The discount code the shop knows. */
  code?: string;
  /** The sponsor's web shop or a page about the offer, http or https. */
  url?: string;
  fetch: OfferFetch;
  /** ISO time the coupons stop being valid. Copied to every coupon when it is fetched. */
  endsAt: string;
  redeem: OfferRedeem;
  active: boolean;
  updatedAt: string;
}

/**
 * Offers bought as an add-on by a sponsor whose package has none (#204).
 * The club invoices it; Courtside only switches it on.
 *
 *   once   500 kr: one offer, during the match or on the match day. `until`
 *          is set to that offer's end time when it is first saved.
 *   month  1 000 kr: any number of offers until `until`, a month after `from`.
 */
export interface OfferAddon {
  kind: "once" | "month";
  /** YYYY-MM-DD, the day it starts. */
  from: string;
  /** ISO time it ends. Absent on a one-time add-on until its offer is saved. */
  until?: string;
}

/** What the admin may send about an offer. */
export interface OfferInput {
  text?: unknown;
  code?: unknown;
  url?: unknown;
  fetch?: unknown;
  endsAt?: unknown;
  redeem?: unknown;
  active?: unknown;
}

/** A refused offer, with the admin's message and the HTTP status. */
export class OfferError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

const DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const MAX_URL = 300;

/** The modes the sponsor may use now, the latest end time it may set, and why when there are none. */
export interface OfferRules {
  modes: OfferFetch[];
  /** ISO time an offer may last until at most. Absent: no limit. */
  maxEndsAt?: string;
  /** Why there are no modes, or why ongoing is missing, for the admin. */
  reason?: string;
  /** Where the right comes from. */
  source: "package" | "month" | "once" | "none";
}

/**
 * Which fetch modes the sponsor's package or add-on gives (#204):
 *
 *   - a package with offers (Platinum by default): every mode, no limit,
 *   - a month add-on: every mode, the end time at most its last day,
 *   - a one-time add-on: during the match or the match day, never ongoing,
 *   - neither, or an add-on that has run out: no offers.
 */
export function offerAllowed(s: SponsorSettings, sponsor: Sponsor, now = Date.now()): OfferRules {
  const pkg = s.packages.find((p) => p.id === sponsor.packageId);
  if (pkg?.offers) return { modes: [...OFFER_FETCH], source: "package" };
  const addon = sponsor.offerAddon;
  if (addon?.kind === "month" && addon.until && now < Date.parse(addon.until)) {
    return { modes: [...OFFER_FETCH], maxEndsAt: addon.until, source: "month" };
  }
  if (addon?.kind === "once" && (!addon.until || now < Date.parse(addon.until))) {
    return {
      modes: ["match", "matchday"],
      ...(addon.until && { maxEndsAt: addon.until }),
      reason: "Tills vidare kräver Platinum eller månadstillägget.",
      source: "once",
    };
  }
  const reason = addon
    ? "Tillägget har gått ut. Lägg till ett nytt för att ge fler erbjudanden."
    : `${pkg?.name ?? "Paketet"} har inga erbjudanden. Lägg till ett tillägg: en gång (500 kr) eller en månad (1 000 kr).`;
  return { modes: [], reason, source: "none" };
}

/** Where a coupon is asked for, as the routes work it out. */
export interface FetchContext {
  /** live: a broadcast; replay: a recording; page: the sponsor page, outside any match. */
  place: "live" | "replay" | "page";
  /** The match's day in the club's time zone, YYYY-MM-DD. Absent on the sponsor page. */
  matchDate?: string;
  /** For live: when the stream stopped, if it has. */
  stoppedAt?: string;
  /** Today in the club's time zone, YYYY-MM-DD. */
  today: string;
}

export type FetchVerdict =
  | { ok: true; fetchBefore: string }
  | { ok: false; reason: string };

/** The last moment a coupon can be fetched: 30 minutes before the end time. */
export function fetchBeforeOf(offer: Pick<SponsorOffer, "endsAt">): string {
  return new Date(Date.parse(offer.endsAt) - FETCH_MARGIN_MS).toISOString();
}

/**
 * Whether a coupon for the sponsor's offer can be fetched here and now
 * (#205). The caller has checked that the sponsor applies to the match.
 */
export function offerFetchable(s: SponsorSettings, sponsor: Sponsor, ctx: FetchContext, now = Date.now()): FetchVerdict {
  const offer = sponsor.offer;
  if (!offer || !offer.active) return { ok: false, reason: "Sponsorn har inget erbjudande just nu." };
  if (!sponsor.active || sponsor.teamsGone) return { ok: false, reason: "Sponsorn har inget erbjudande just nu." };

  const rules = offerAllowed(s, sponsor, now);
  if (!rules.modes.includes(offer.fetch)) return { ok: false, reason: "Erbjudandet går inte längre att hämta." };
  if (rules.maxEndsAt && Date.parse(offer.endsAt) > Date.parse(rules.maxEndsAt)) {
    return { ok: false, reason: "Erbjudandet går inte längre att hämta." };
  }
  if (now >= Date.parse(offer.endsAt) - FETCH_MARGIN_MS) {
    return { ok: false, reason: "Erbjudandet går inte längre att hämta." };
  }

  const inMode = (() => {
    switch (offer.fetch) {
      case "ongoing":
        return true;
      case "matchday":
        return ctx.place !== "page" && ctx.matchDate === ctx.today;
      case "match":
        if (ctx.place !== "live") return false;
        return !ctx.stoppedAt || now - Date.parse(ctx.stoppedAt) < AFTER_WHISTLE_MS;
    }
  })();
  if (!inMode) return { ok: false, reason: "Erbjudandet går inte längre att hämta." };
  return { ok: true, fetchBefore: fetchBeforeOf(offer) };
}

// --- What the admin sends (#203, #204) ---

/**
 * An offer from the admin's input, checked against the sponsor's rules.
 * `current` is the offer as it is: fields left out keep its values.
 */
export function checkOffer(input: OfferInput, current: SponsorOffer | undefined, rules: OfferRules, now = Date.now()): SponsorOffer {
  const pick = <K extends keyof OfferInput>(k: K) => (input[k] !== undefined ? input[k] : current?.[k as keyof SponsorOffer]);

  const text = typeof pick("text") === "string" ? (pick("text") as string).trim().replace(/\s+/g, " ") : "";
  if (!text || text.length > MAX_OFFER_TEXT) throw new OfferError(`Erbjudandet ska vara 1–${MAX_OFFER_TEXT} tecken.`);

  const rawCode = pick("code");
  const code = typeof rawCode === "string" ? rawCode.trim() : "";
  if (rawCode !== undefined && rawCode !== null && typeof rawCode !== "string") throw new OfferError("Rabattkoden ska vara text.");
  if (code.length > MAX_OFFER_CODE) throw new OfferError(`Rabattkoden får vara högst ${MAX_OFFER_CODE} tecken.`);

  const url = checkOfferUrl(pick("url"));

  const fetch = pick("fetch");
  if (!OFFER_FETCH.includes(fetch as OfferFetch)) throw new OfferError("Välj när erbjudandet kan hämtas.");
  const redeem = pick("redeem") ?? "staff";
  if (!OFFER_REDEEM.includes(redeem as OfferRedeem)) throw new OfferError("Välj hur kupongen löses in.");

  const active = pick("active") ?? true;
  if (typeof active !== "boolean") throw new OfferError("Ange om erbjudandet är på.");

  const endsAtRaw = pick("endsAt");
  const endsMs = typeof endsAtRaw === "string" ? Date.parse(endsAtRaw) : NaN;
  if (Number.isNaN(endsMs)) throw new OfferError("Ange en sluttid.");
  // Only a new end time must lie ahead: switching an old offer off is always fine.
  const endsChanged = input.endsAt !== undefined && endsAtRaw !== current?.endsAt;
  if ((endsChanged || !current) && endsMs <= now) throw new OfferError("Sluttiden har redan passerat.");

  if (active) {
    if (rules.modes.length === 0) throw new OfferError(rules.reason ?? "Sponsorn kan inte ha erbjudanden.");
    if (!rules.modes.includes(fetch as OfferFetch)) {
      throw new OfferError(rules.reason ?? "Det läget ingår inte i sponsorns paket.");
    }
    if (rules.maxEndsAt && endsMs > Date.parse(rules.maxEndsAt)) {
      throw new OfferError(`Sluttiden får vara högst ${formatSv(rules.maxEndsAt)}, när tillägget slutar.`);
    }
  }

  return {
    text,
    ...(code && { code }),
    ...(url && { url }),
    fetch: fetch as OfferFetch,
    endsAt: new Date(endsMs).toISOString(),
    redeem: redeem as OfferRedeem,
    active,
    updatedAt: new Date(now).toISOString(),
  };
}

/** An add-on from the admin's input (#204). */
export function checkAddon(input: { kind?: unknown; from?: unknown }): OfferAddon {
  if (input.kind !== "once" && input.kind !== "month") throw new OfferError("Välj en gång eller en månad.");
  if (typeof input.from !== "string" || !DATE.test(input.from) || Number.isNaN(Date.parse(input.from))) {
    throw new OfferError("Startdatumet ska skrivas ÅÅÅÅ-MM-DD.");
  }
  if (input.kind === "once") return { kind: "once", from: input.from };
  return { kind: "month", from: input.from, until: monthAfter(input.from) };
}

/**
 * The end of a month add-on: midnight, Swedish winter time, at the start of
 * the same date next month. From 29 November it runs to the end of 28
 * December; from 31 January to the end of 27 (or 28) February.
 */
export function monthAfter(from: string): string {
  const [y, m, d] = from.split("-").map(Number);
  const lastOfNext = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const end = new Date(Date.UTC(y, m, Math.min(d, lastOfNext)));
  // Midnight in Sweden at the start of that day; the add-on ends just before it.
  return new Date(end.getTime() - 60 * 60 * 1000).toISOString();
}

function checkOfferUrl(raw: unknown): string {
  if (raw === undefined || raw === null || raw === "") return "";
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text) return "";
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new OfferError("Länken ska börja med http:// eller https://.");
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || text.length > MAX_URL) {
    throw new OfferError("Länken ska börja med http:// eller https://.");
  }
  return url.toString();
}

/** "31 dec 23:59" in Swedish time, for a message to the admin. */
export function formatSv(iso: string): string {
  try {
    return new Intl.DateTimeFormat("sv-SE", {
      timeZone: process.env.CLUB_TIMEZONE || "Europe/Stockholm",
      day: "numeric", month: "short", hour: "2-digit", minute: "2-digit",
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

/** What a viewer may see of an offer: never the rules behind it. */
export interface PublicOffer {
  sponsorId: string;
  name: string;
  logoUrl?: string;
  text: string;
  fetchBefore: string;
  endsAt: string;
}
