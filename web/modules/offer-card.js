// === A sponsor's offer in the player (#217–#219) ===
//
// While a sponsor's clip plays in a period break, in overtime and at the end,
// and on the waiting screen before an announced match, its offer is shown:
//
//   - on a touch screen, a button "Hämta erbjudandet": the coupon slides up
//     over the player in a sheet, and the match goes on (#217)
//   - on a screen without touch (a computer, a TV through HDMI), a QR code to
//     scan with the phone, about a sixth of the player's height (#218)
//
// Both carry "Tidsbegränsat · hämta före 22:30". Never during play, never in
// the corner logo. Live and in replays alike: the server decides which offers
// can be fetched where (#219).
//
// Known limit: the code is drawn by the player, not in the video. Sent to a
// TV with AirPlay or Chromecast it is not seen there.

import QRCode from "qrcode";
import { escapeHtml } from "./utils.js";
import { formatEnd, rememberCoupon } from "./coupons.js";

/** The surfaces a coupon can be fetched from in the player. */
const PLAYER_SURFACES = ["p1", "p2", "p3", "ot", "end", "waiting"];

let card = null;
let sheet = null;
/** The waiting screen's timer that shows the next offer. */
let rotation = null;

/** A touch screen gets the button, anything else the QR code. */
export function prefersButton() {
  try {
    return window.matchMedia("(pointer: coarse)").matches;
  } catch {
    return false;
  }
}

/** /e/<sponsor>?… for this match: the same address for the QR code and the button (#213). */
export function fetchUrl(offer, { surface, streamId, vodId, matchId }, { absolute = false, inSheet = false } = {}) {
  const q = new URLSearchParams({ y: surface });
  if (streamId) q.set("s", streamId);
  else if (vodId) q.set("v", vodId);
  else if (matchId) q.set("m", matchId);
  if (inSheet) q.set("sheet", "1");
  const path = `/e/${encodeURIComponent(offer.sponsorId)}?${q}`;
  return absolute ? `${location.origin}${path}` : path;
}

/** The offer still has time left to fetch. */
function fetchable(offer) {
  return offer && Date.parse(offer.fetchBefore) > Date.now();
}

/**
 * Show one offer in `container` (the player, or the waiting screen), for the
 * given place in the match. Replaces any offer already shown.
 */
export async function showOffer(offer, context, container) {
  removeCard();
  if (!fetchable(offer) || !container || !PLAYER_SURFACES.includes(context.surface)) return;
  const el = document.createElement("div");
  el.className = `offer-card${context.surface === "waiting" ? " is-waiting" : ""}`;
  el.setAttribute("role", "complementary");
  el.setAttribute("aria-label", `Erbjudande från ${offer.name}`);
  const limit = `Tidsbegränsat · hämta före ${escapeHtml(formatEnd(offer.fetchBefore))}`;

  if (prefersButton()) {
    el.classList.add("is-button");
    el.innerHTML = `
      <div class="offer-card-text"><b>${escapeHtml(offer.name)}:</b> ${escapeHtml(offer.text)}</div>
      <button type="button" class="offer-card-btn">Hämta erbjudandet</button>
      <div class="offer-card-limit">${limit}</div>`;
    el.querySelector("button").addEventListener("click", (e) => {
      e.stopPropagation();
      openSheet(offer, context);
    });
  } else {
    el.classList.add("is-qr");
    let svg = "";
    try {
      svg = await QRCode.toString(fetchUrl(offer, context, { absolute: true }), { type: "svg", margin: 1, color: { dark: "#0a0a0a", light: "#ffffff" } });
    } catch {
      return;
    }
    el.innerHTML = `
      <div class="offer-card-qr" aria-hidden="true">${svg}</div>
      <div class="offer-card-body">
        <div class="offer-card-lead">Skanna med mobilen</div>
        <div class="offer-card-text"><b>${escapeHtml(offer.name)}:</b> ${escapeHtml(offer.text)}</div>
        <div class="offer-card-limit">${limit}</div>
      </div>`;
  }
  // Clicks on the card never reach the player under it.
  el.addEventListener("click", (e) => e.stopPropagation());
  if (card) card.remove();
  card = el;
  container.append(el);
}

export function hideOffer() {
  clearInterval(rotation);
  rotation = null;
  removeCard();
}

function removeCard() {
  card?.remove();
  card = null;
}

// --- The waiting screen (#149): its sponsors' offers, one at a time ---


/** Show the waiting screen's offers in `container`, a new one every 20 s; none: hide. */
export function showWaitingOffers(offers, matchId, container) {
  const list = (offers || []).filter(fetchable);
  if (list.length === 0 || !container) {
    if (card?.classList.contains("is-waiting")) hideOffer();
    return;
  }
  let i = 0;
  const shown = card?.classList.contains("is-waiting") && card.dataset.sponsor;
  if (shown && list.some((o) => o.sponsorId === shown) && card.isConnected) return;
  const draw = () => {
    const offer = list[i % list.length];
    i++;
    showOffer(offer, { surface: "waiting", matchId }, container).then(() => {
      if (card) card.dataset.sponsor = offer.sponsorId;
    });
  };
  clearInterval(rotation);
  rotation = null;
  draw();
  if (list.length > 1) rotation = setInterval(draw, 20_000);
}

/** The coupon in a sheet over the player: the match goes on under it (#217). */
function openSheet(offer, context) {
  closeSheet();
  const el = document.createElement("div");
  el.className = "offer-sheet";
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-modal", "true");
  el.setAttribute("aria-label", `Kupong från ${offer.name}`);
  el.innerHTML = `
    <div class="offer-sheet-panel">
      <div class="offer-sheet-head">
        <span>Din kupong</span>
        <button type="button" class="offer-sheet-close" aria-label="Stäng">✕</button>
      </div>
      <iframe class="offer-sheet-frame" title="Kupong från ${escapeHtml(offer.name)}" src="${escapeHtml(fetchUrl(offer, context, { inSheet: true }))}"></iframe>
    </div>`;
  el.addEventListener("click", (e) => {
    if (e.target === el) closeSheet();
  });
  el.querySelector(".offer-sheet-close").addEventListener("click", closeSheet);
  document.addEventListener("keydown", onKey);
  // In the player's own fullscreen only what is inside it is seen.
  (document.fullscreenElement || document.webkitFullscreenElement || document.body).append(el);
  sheet = el;
  el.querySelector(".offer-sheet-close").focus();
}

function onKey(e) {
  if (e.key === "Escape") closeSheet();
}

function closeSheet() {
  document.removeEventListener("keydown", onKey);
  sheet?.remove();
  sheet = null;
  // The coupon page in the sheet saved it in this browser's list already;
  // a redraw of "Dina kuponger" picks it up.
  window.dispatchEvent(new CustomEvent("courtside:coupons"));
}

/** For a page that gets a coupon some other way. */
export { rememberCoupon };
