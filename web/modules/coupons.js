// === The browser remembers its coupons (#212) ===
//
// The server holds a coupon; this browser holds the link to it, so nobody
// needs to sign in. Kept in localStorage: a valid coupon is still here after
// the tab or the browser is closed, so it can be found in the shop.
//
// An expired coupon leaves the list when the list is read. A tab that already
// shows it keeps showing "Utgången" until it is closed (the coupon page reads
// the coupon itself, not this list).
//
// Nothing about the viewer is stored: the coupon's id, the sponsor's name, the
// offer's text and its end time.

import { CONFIG } from "./config.js";

const KEY = "courtside-coupons";
/** More than anyone needs; keeps a broken loop from filling storage. */
const MAX = 50;

function read() {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) || "[]");
    return Array.isArray(list) ? list.filter((c) => c && typeof c.id === "string" && typeof c.endsAt === "string") : [];
  } catch {
    return [];
  }
}

function write(list) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list.slice(-MAX)));
  } catch {
    // Private mode or full: the coupon is still on the server and in this tab.
  }
}

/** Valid coupons, soonest to end first. Expired ones are dropped from storage. */
export function savedCoupons(now = Date.now()) {
  const all = read();
  const valid = all.filter((c) => Date.parse(c.endsAt) > now);
  if (valid.length !== all.length) write(valid);
  return valid.sort((a, b) => Date.parse(a.endsAt) - Date.parse(b.endsAt));
}

/** Remember a coupon the server gave us. */
export function rememberCoupon(c) {
  if (!c || typeof c.id !== "string") return;
  const entry = {
    id: c.id,
    sponsorId: c.sponsor?.id || c.sponsorId || "",
    sponsorName: c.sponsor?.name || c.sponsorName || "",
    text: c.text || "",
    endsAt: c.endsAt,
  };
  write([...read().filter((x) => x.id !== entry.id), entry]);
}

/** The id of the coupon this browser has for a sponsor's offer, to send as `have` (#213). */
export function couponFor(sponsorId, now = Date.now()) {
  const found = read().filter((c) => c.sponsorId === sponsorId && Date.parse(c.endsAt) > now);
  return found.length ? found[found.length - 1].id : null;
}

/** A redeemed coupon has done its job: it leaves the list. */
export function forgetCoupon(id) {
  write(read().filter((c) => c.id !== id));
}

/** "23:00", or "fre 23:00" when it is not today, or "31 dec 23:59" further off. */
export function formatEnd(iso, now = Date.now()) {
  const d = new Date(iso);
  const time = d.toLocaleTimeString("sv-SE", { hour: "2-digit", minute: "2-digit" });
  const days = (d - new Date(new Date(now).toDateString())) / 86400000;
  if (days < 1) return time;
  if (days < 7) return `${d.toLocaleDateString("sv-SE", { weekday: "short" })} ${time}`;
  return `${d.toLocaleDateString("sv-SE", { day: "numeric", month: "short" })} ${time}`;
}

/** "4 h 12 min kvar", "12 min kvar", "under en minut kvar". */
export function formatLeft(ms) {
  if (ms <= 0) return "";
  const min = Math.floor(ms / 60000);
  if (min < 1) return "under en minut kvar";
  const days = Math.floor(min / 1440);
  if (days >= 2) return `${days} dagar kvar`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h > 0 ? `${h} h ${m} min kvar` : `${m} min kvar`;
}

/**
 * The "Dina kuponger" box (#212): a link per valid coupon, or nothing when
 * there are none. `into` is the element to fill.
 */
export function renderSavedCoupons(into, exceptId = null) {
  if (!into) return;
  draw(into, exceptId);
  // A coupon redeemed in the shop, or gone from the server, leaves the list.
  checkWithServer().then((changed) => { if (changed) draw(into, exceptId); });
}

/** Ask the server about each saved coupon, at most once a minute; true when one was dropped. */
let checkedAt = 0;
async function checkWithServer() {
  if (Date.now() - checkedAt < 60_000) return false;
  checkedAt = Date.now();
  let changed = false;
  await Promise.all(savedCoupons().map(async (c) => {
    try {
      const res = await fetch(`${CONFIG.API_URL}/api/coupons/${encodeURIComponent(c.id)}`, { cache: "no-store" });
      if (res.status === 404) {
        forgetCoupon(c.id);
        changed = true;
        return;
      }
      if (!res.ok) return;
      const body = await res.json();
      if (body.coupon?.redeemedAt || body.coupon?.expired) {
        forgetCoupon(c.id);
        changed = true;
      }
    } catch { /* offline: keep it */ }
  }));
  return changed;
}

function draw(into, exceptId) {
  const list = savedCoupons().filter((c) => c.id !== exceptId);
  into.classList.toggle("hidden", list.length === 0);
  if (list.length === 0) {
    into.innerHTML = "";
    return;
  }
  const esc = (s) => String(s).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" })[ch]);
  into.innerHTML = `
    <div class="saved-coupons-title">Dina kuponger</div>
    ${list.map((c) => `
      <a class="saved-coupon" href="/k/${encodeURIComponent(c.id)}">
        <span class="saved-coupon-name">${esc(c.sponsorName)}</span>
        <span class="saved-coupon-text">${esc(c.text)}</span>
        <span class="saved-coupon-end">Gäller till ${esc(formatEnd(c.endsAt))}</span>
      </a>`).join("")}`;
}
