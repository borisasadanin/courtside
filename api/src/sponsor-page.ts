/**
 * A sponsor's own page (#223–#225): what the customer needs to find the shop
 * and see what it offers. Every package has one; the admin fills it in from
 * what the sponsor sends.
 *
 * Stored on the sponsor in config/sponsors.json; its pictures under
 * config/sponsor-pages/<sponsor>/ (sponsors.ts).
 */
import { OfferError } from "./offers.js";

export const MAX_ABOUT = 1000;
export const MAX_ADDRESS = 200;
export const MAX_HOURS = 300;
export const MAX_FIELD = 120;
/** Pictures per page (#224). */
export const MAX_PAGE_IMAGES = 6;
/** The largest picture the admin may send, before it is scaled. */
export const MAX_PAGE_IMAGE_BYTES = 2 * 1024 * 1024;
/** Pictures are scaled to at most this many pixels on the longer side. */
export const PAGE_IMAGE_MAX_PX = 1600;

export interface PageImage {
  id: string;
  type: string;
  updatedAt: string;
}

export interface SponsorPage {
  about?: string;
  address?: string;
  /** A few lines of free text: "Mån–fre 10–20". */
  hours?: string;
  phone?: string;
  email?: string;
  website?: string;
  images: PageImage[];
  /** The sponsor's ready clips shown on the page, in order (#225). */
  clipIds: string[];
}

export interface PageInput {
  about?: unknown;
  address?: unknown;
  hours?: unknown;
  phone?: unknown;
  email?: unknown;
  website?: unknown;
  clipIds?: unknown;
}

const EMAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;
const PHONE = /^[+0-9 ()-]{5,30}$/;

/** Text kept as written, line breaks too, trimmed; "" when empty. */
function text(raw: unknown, max: number, label: string, multiline = false): string {
  if (raw === null || raw === undefined) return "";
  if (typeof raw !== "string") throw new OfferError(`${label} ska vara text.`);
  const value = multiline
    ? raw.replace(/\r\n/g, "\n").split("\n").map((l) => l.trim()).join("\n").replace(/\n{3,}/g, "\n\n").trim()
    : raw.trim().replace(/\s+/g, " ");
  if (value.length > max) throw new OfferError(`${label} får vara högst ${max} tecken.`);
  return value;
}

function website(raw: unknown): string {
  const value = text(raw, 300, "Webbplatsen");
  if (!value) return "";
  try {
    const url = new URL(value);
    if (url.protocol === "http:" || url.protocol === "https:") return url.toString();
  } catch { /* below */ }
  throw new OfferError("Webbplatsen ska börja med http:// eller https://.");
}

/**
 * The page from the admin's input. Fields left out keep their values; "" or
 * null clears one. `ownClips` are the sponsor's own clips: only those may be
 * shown on its page.
 */
export function checkPage(input: PageInput, current: SponsorPage | undefined, ownClips: Set<string>): SponsorPage {
  const base: SponsorPage = current ? structuredClone(current) : { images: [], clipIds: [] };
  const set = (key: "about" | "address" | "hours" | "phone" | "email" | "website", value: string) => {
    if (value) base[key] = value;
    else delete base[key];
  };
  if (input.about !== undefined) set("about", text(input.about, MAX_ABOUT, "Texten om företaget", true));
  if (input.address !== undefined) set("address", text(input.address, MAX_ADDRESS, "Adressen"));
  if (input.hours !== undefined) set("hours", text(input.hours, MAX_HOURS, "Öppettiderna", true));
  if (input.phone !== undefined) {
    const phone = text(input.phone, 30, "Telefonnumret");
    if (phone && !PHONE.test(phone)) throw new OfferError("Telefonnumret ska bara ha siffror, mellanslag och +.");
    set("phone", phone);
  }
  if (input.email !== undefined) {
    const email = text(input.email, MAX_FIELD, "Mejladressen");
    if (email && !EMAIL.test(email)) throw new OfferError("Mejladressen ser inte rätt ut.");
    set("email", email);
  }
  if (input.website !== undefined) set("website", website(input.website));
  if (input.clipIds !== undefined) {
    if (!Array.isArray(input.clipIds) || input.clipIds.some((x) => typeof x !== "string" || !ownClips.has(x))) {
      throw new OfferError("Välj bara sponsorns egna klipp.");
    }
    base.clipIds = [...new Set(input.clipIds as string[])];
  }
  return base;
}

/** The page has something to show: text, pictures or clips. */
export function pageHasContent(page: SponsorPage | undefined): boolean {
  if (!page) return false;
  return Boolean(page.about || page.address || page.hours || page.phone || page.email || page.website
    || page.images.length > 0 || page.clipIds.length > 0);
}
