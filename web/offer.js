// === Coupons and sponsor pages (#202) ===
//
// One small page for three addresses, none behind the viewer PIN: whoever
// scans the QR code on the TV has not signed in on the phone.
//
//   /e/<sponsor>?m=|s=|v=&y=<surface>   fetch a coupon, then go on to it (#213)
//   /k/<coupon>                         the coupon, shown in the shop (#210, #211)
//   /sponsor/<sponsor>                  the sponsor's page (#226–#228)
//
// With ?sheet=1 the page is drawn inside the player's sheet (#217): no club
// header, a transparent background.

import Hls from "hls.js";
import { CONFIG } from "./modules/config.js";
import { loadClub } from "./modules/club.js";
import { escapeHtml } from "./modules/utils.js";
import { getViewerId } from "./modules/viewer-id.js";
import { couponFor, forgetCoupon, formatEnd, formatLeft, rememberCoupon, renderSavedCoupons } from "./modules/coupons.js";

const view = document.getElementById("offerView");
const params = new URLSearchParams(location.search);
const sheet = params.has("sheet");
if (sheet) document.body.classList.add("sheet");

const api = (path) => `${CONFIG.API_URL}${path}`;
const esc = escapeHtml;

function message(title, text, links = "") {
  view.innerHTML = `<div class="offer-message"><h1>${esc(title)}</h1><p>${esc(text)}</p>${links}</div>`;
}

async function getJson(url, init) {
  const res = await fetch(url, init);
  let body = null;
  try { body = await res.json(); } catch { /* none */ }
  return { status: res.status, ok: res.ok, body: body || {} };
}

// ============================
// /e/<sponsor>: fetch a coupon (#213)
// ============================

async function fetchCoupon(sponsorId) {
  document.body.dataset.titleSuffix = "Hämtar erbjudandet";
  const body = { surface: params.get("y") || "" };
  if (params.get("m")) body.match = params.get("m");
  if (params.get("s")) body.stream = params.get("s");
  if (params.get("v")) body.vod = params.get("v");
  const have = couponFor(sponsorId);
  if (have) body.have = have;
  try {
    const res = await getJson(api(`/api/offers/${encodeURIComponent(sponsorId)}/coupons`), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (res.ok && res.body.coupon) {
      rememberCoupon(res.body.coupon);
      location.replace(`/k/${encodeURIComponent(res.body.coupon.id)}${sheet ? "?sheet=1" : ""}`);
      return;
    }
    if (res.status === 410) {
      const url = res.body.sponsor?.url;
      return message(
        "Erbjudandet går inte längre att hämta",
        res.body.error || "Tiden för erbjudandet har gått ut.",
        url ? `<p><a href="${esc(url)}" target="_blank" rel="noopener sponsored">Till ${esc(res.body.sponsor.name || "sponsorn")}</a></p>` : "",
      );
    }
    if (res.status === 429) return message("Vänta lite", "För många försök på kort tid. Prova igen om en minut.");
    return message("Erbjudandet finns inte", res.body.error || "Länken pekar inte på något erbjudande.");
  } catch {
    return message("Ingen kontakt", "Kontrollera uppkopplingen och skanna igen.");
  }
}

// ============================
// /k/<coupon>: the coupon (#210, #211)
// ============================

let coupon = null;
/** Server time minus this device's: the countdown follows the server's clock. */
let skew = 0;
let ticker = null;
let confirming = false;
let errorText = "";

const now = () => Date.now() + skew;

async function showCoupon(id) {
  document.body.dataset.titleSuffix = "Kupong";
  try {
    const res = await getJson(api(`/api/coupons/${encodeURIComponent(id)}`), { cache: "no-store" });
    if (!res.ok) return message("Kupongen finns inte", "Den kan ha gått ut för mer än ett dygn sedan.");
    setCoupon(res.body.coupon);
  } catch {
    message("Ingen kontakt", "Kontrollera uppkopplingen och ladda om sidan.");
  }
}

function setCoupon(c) {
  coupon = c;
  if (c.now) skew = Date.parse(c.now) - Date.now();
  // A redeemed coupon has done its job: it leaves "Dina kuponger".
  if (c.redeemedAt) forgetCoupon(c.id);
  else if (!c.expired) rememberCoupon(c);
  if (!sheet) renderSavedCoupons(document.getElementById("savedCoupons"), c.id);
  drawCoupon();
  clearInterval(ticker);
  ticker = setInterval(tick, 1000);
}

function state() {
  if (coupon.redeemedAt) return "redeemed";
  if (coupon.expired || now() >= Date.parse(coupon.endsAt)) return "expired";
  return "valid";
}

function tick() {
  if (!coupon) return;
  const s = state();
  if (s === "expired" && !coupon.expired) {
    // Ran out while open: the page changes by itself, no reload needed.
    coupon.expired = true;
    confirming = false;
    drawCoupon();
    return;
  }
  const left = document.getElementById("couponLeft");
  if (left && s === "valid") left.textContent = formatLeft(Date.parse(coupon.endsAt) - now());
  const clock = document.getElementById("couponClock");
  if (clock) clock.textContent = new Date(now()).toLocaleTimeString("sv-SE");
}

function drawCoupon() {
  const c = coupon;
  const s = state();
  const sponsor = c.sponsor || {};
  const logo = sponsor.logoUrl ? `<img src="${esc(api(sponsor.logoUrl))}" alt="">` : "";
  const time = (iso) => new Date(iso).toLocaleTimeString("sv-SE", { hour: "2-digit", minute: "2-digit" });

  let body;
  if (s === "redeemed") {
    body = `<div class="coupon-status is-redeemed">Inlöst ${esc(time(c.redeemedAt))}</div>
      <div class="coupon-left">Kupongen är förbrukad och kan inte användas igen.</div>`;
  } else if (s === "expired") {
    body = `<div class="coupon-status is-expired">Utgången</div>
      <div class="coupon-left">Gällde till ${esc(formatEnd(c.endsAt, now()))}</div>`;
  } else {
    body = `<div class="coupon-ends">Gäller till ${esc(formatEnd(c.endsAt, now()))}</div>
      <div class="coupon-left" id="couponLeft">${esc(formatLeft(Date.parse(c.endsAt) - now()))}</div>
      <div class="coupon-clock" aria-hidden="true"><span class="coupon-pulse"></span><span id="couponClock">${esc(new Date(now()).toLocaleTimeString("sv-SE"))}</span></div>`;
  }

  let redeem = "";
  if (s === "valid" && c.redeem === "staff") {
    redeem = confirming
      ? `<div class="coupon-confirm" role="alertdialog" aria-labelledby="confirmText">
          <p id="confirmText">Lös in kupongen nu? Den kan inte användas igen.</p>
          <div class="row">
            <button class="coupon-btn" id="redeemYes" type="button">Ja, lös in</button>
            <button class="coupon-btn secondary" id="redeemNo" type="button">Avbryt</button>
          </div>
        </div>`
      : `<div class="coupon-redeem"><button class="coupon-btn" id="redeemStart" type="button">Lös in – för personalen</button></div>`;
  }

  const links = [];
  if (c.url) links.push(`<a href="${esc(c.url)}" target="_blank" rel="noopener sponsored">Till erbjudandet</a>`);
  if (sponsor.pageUrl) links.push(`<a href="${esc(sponsor.pageUrl)}" ${sheet ? 'target="_blank" rel="noopener"' : ""}>Adress och öppettider</a>`);
  else if (sponsor.url) links.push(`<a href="${esc(sponsor.url)}" target="_blank" rel="noopener sponsored">${esc(sponsor.name)}</a>`);
  if (sheet) links.push(`<a href="/k/${esc(c.id)}" target="_blank" rel="noopener">Öppna kupongen i en egen flik</a>`);

  const help = s !== "valid" ? ""
    : c.redeem === "staff" ? "Visa kupongen i kassan. Personalen trycker på Lös in."
    : "Visa kupongen i kassan.";

  view.innerHTML = `
    <div class="coupon-card is-${s}">
      <div class="coupon-sponsor">${logo}<span class="coupon-sponsor-name">${esc(sponsor.name || "")}</span></div>
      <div class="coupon-text">${esc(c.text)}</div>
      ${c.code ? `<div class="coupon-code">Kod: <b>${esc(c.code)}</b></div>` : ""}
      ${body}
      ${c.match?.name ? `<div class="coupon-match">Hämtad under ${esc(c.match.name)}</div>` : ""}
      ${redeem}
      ${errorText ? `<div class="coupon-error" role="alert">${esc(errorText)}</div>` : ""}
      ${links.length ? `<div class="coupon-links">${links.join("")}</div>` : ""}
    </div>
    ${help ? `<p class="coupon-help">${esc(help)}</p>` : ""}`;

  document.getElementById("redeemStart")?.addEventListener("click", () => {
    confirming = true;
    errorText = "";
    drawCoupon();
    document.getElementById("redeemNo")?.focus();
  });
  document.getElementById("redeemNo")?.addEventListener("click", () => {
    confirming = false;
    drawCoupon();
  });
  document.getElementById("redeemYes")?.addEventListener("click", redeem_);
}

async function redeem_() {
  const yes = document.getElementById("redeemYes");
  if (yes) yes.disabled = true;
  try {
    const res = await getJson(api(`/api/coupons/${encodeURIComponent(coupon.id)}/redeem`), { method: "POST" });
    confirming = false;
    if (res.ok) {
      errorText = "";
      setCoupon(res.body.coupon);
      return;
    }
    errorText = res.status === 409 ? "Redan inlöst." : res.status === 410 ? "Kupongen har gått ut." : (res.body.error || "Det gick inte att lösa in.");
    // Read it again: it may have been redeemed on another phone.
    const again = await getJson(api(`/api/coupons/${encodeURIComponent(coupon.id)}`), { cache: "no-store" });
    if (again.ok) setCoupon(again.body.coupon);
    else drawCoupon();
  } catch {
    confirming = false;
    errorText = "Ingen kontakt. Försök igen.";
    drawCoupon();
  }
}

// ============================
// /sponsor/<id>: the sponsor page (#226–#228)
// ============================

async function showSponsorPage(id) {
  let res;
  try {
    res = await getJson(api(`/api/sponsor-pages/${encodeURIComponent(id)}`));
  } catch {
    return message("Ingen kontakt", "Kontrollera uppkopplingen och ladda om sidan.");
  }
  if (!res.ok) return message("Sidan finns inte", "Sponsorn har ingen sida just nu.");
  const { sponsor, page, images, clips, offer } = res.body;
  document.body.dataset.titleSuffix = sponsor.name;
  document.title = sponsor.name;

  const facts = [];
  if (page.address) {
    const map = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(page.address)}`;
    facts.push(fact("Adress", `${esc(page.address)}<br><a href="${esc(map)}" target="_blank" rel="noopener">Visa på kartan</a>`));
  }
  if (page.hours) facts.push(fact("Öppettider", esc(page.hours)));
  const contact = [];
  if (page.phone) contact.push(`<a href="tel:${esc(page.phone.replace(/[^+0-9]/g, ""))}">${esc(page.phone)}</a>`);
  if (page.email) contact.push(`<a href="mailto:${esc(page.email)}">${esc(page.email)}</a>`);
  const site = page.website || sponsor.url;
  if (site) contact.push(`<a href="${esc(site)}" target="_blank" rel="noopener sponsored">${esc(site.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, ""))}</a>`);
  if (contact.length) facts.push(fact("Kontakt", contact.join("<br>")));

  view.innerHTML = `
    <div class="sp-head">
      ${sponsor.logoUrl ? `<img src="${esc(api(sponsor.logoUrl))}" alt="">` : ""}
      <h1>${esc(sponsor.name)}</h1>
    </div>
    ${offer ? `
      <div class="sp-offer">
        <div class="sp-offer-text">${esc(offer.text)}</div>
        <div class="sp-offer-when">Tidsbegränsat · hämta före ${esc(formatEnd(offer.fetchBefore))}</div>
        <a class="coupon-btn" href="/e/${esc(sponsor.id)}?y=sponsor-page">Hämta erbjudandet</a>
      </div>` : ""}
    ${page.about ? `<div class="sp-about">${esc(page.about)}</div>` : ""}
    ${facts.length ? `<div class="sp-facts">${facts.join("")}</div>` : ""}
    ${clips.length ? `<div class="sp-clips">${clips.map((c) => `<video data-clip="${esc(c.id)}" controls playsinline preload="none"></video>`).join("")}</div>` : ""}
    ${images.length ? `<div class="sp-images">${images.map((src) => `<img src="${esc(api(src))}" alt="" loading="lazy">`).join("")}</div>` : ""}`;

  for (const video of view.querySelectorAll("video[data-clip]")) {
    const clip = clips.find((c) => c.id === video.dataset.clip);
    if (clip) attachClip(video, clip, sponsor.id);
  }
}

function fact(label, valueHtml) {
  return `<div class="sp-fact"><div class="sp-fact-label">${esc(label)}</div><div class="sp-fact-value">${valueHtml}</div></div>`;
}

/** Play a clip on the page and report what the viewer saw of it, on the surface sponsor-page (#227). */
function attachClip(video, clip, sponsorId) {
  const src = api(clip.hlsUrl);
  if (video.canPlayType("application/vnd.apple.mpegurl")) {
    video.src = src;
  } else if (Hls.isSupported()) {
    const hls = new Hls();
    hls.loadSource(src);
    hls.attachMedia(video);
  } else {
    video.src = src;
  }
  let started = 0;
  let completed = 0;
  let sounded = 0;
  const send = (kind) => {
    fetch(api(`/api/sponsor-pages/${encodeURIComponent(sponsorId)}/events`), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ viewerId: getViewerId(), clipId: clip.id, kind }),
      keepalive: true,
    }).catch(() => {});
  };
  video.addEventListener("playing", () => {
    if (started > completed) return;
    started++;
    send("start");
    if (!video.muted && video.volume > 0 && sounded < started) { sounded++; send("sound"); }
  });
  video.addEventListener("volumechange", () => {
    if (started > sounded && !video.muted && video.volume > 0) { sounded++; send("sound"); }
  });
  video.addEventListener("ended", () => {
    if (completed < started) { completed++; send("complete"); }
  });
}

// ============================
// Boot
// ============================

const [, kind, id] = location.pathname.match(/^\/(e|k|sponsor)\/([A-Za-z0-9_-]+)\/?$/) || [];

loadClub().then(() => {
  if (document.body.dataset.titleSuffix && document.title.indexOf(document.body.dataset.titleSuffix) < 0) {
    document.title = document.body.dataset.titleSuffix;
  }
});

if (!sheet) renderSavedCoupons(document.getElementById("savedCoupons"), kind === "k" ? id : null);

if (kind === "e") fetchCoupon(id);
else if (kind === "k") showCoupon(id);
else if (kind === "sponsor") showSponsorPage(id);
else message("Sidan finns inte", "Länken pekar inte på något erbjudande.");
