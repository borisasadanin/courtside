// === /lag: login, API calls and small building blocks ===
//
// The club's page for the viewer app SportAlong: who may watch a team, the
// invitations, the matches and the covers. Its own bundle, like the guest
// page: a team leader never loads the club's site.
//
// An administrator comes in with the session the website already has. A leader
// has a code of their own, and a session kept apart from it.

import { CONFIG } from "../config.js";
import { state } from "../state.js";
import { escapeHtml, mediaUrl } from "../utils.js";

export const esc = escapeHtml;

const LEADER_KEY = "leaderToken";

/** Shared by the parts of the page. `status` is the last GET /status. */
export const lag = {
  status: null,
  teamId: null,
  tab: "viewers",
  /** The match whose own cover is being chosen, or null for the team's. */
  coverMatchId: null,
};

export const team = () => lag.status?.teams.find((t) => t.id === lag.teamId) || null;
export const isAdmin = () => lag.status?.role === "admin";
export const enc = encodeURIComponent;

let leaderToken = localStorage.getItem(LEADER_KEY) || null;
let onLoggedOut = null;

export const hasSession = () => !!(state.adminToken || leaderToken);
export function onSessionEnd(fn) { onLoggedOut = fn; }

/** The administrator's session wins when a browser has both. */
function headers() {
  return state.adminToken ? { "X-Admin-Token": state.adminToken } : { "X-Leader-Token": leaderToken || "" };
}

export function logOut() {
  if (state.adminToken) {
    // The same session as on the website, so it ends there too.
    state.adminToken = null;
    state.viewerToken = null;
    localStorage.removeItem("adminToken");
    localStorage.removeItem("viewerToken");
  }
  leaderToken = null;
  localStorage.removeItem(LEADER_KEY);
  forgetPictures();
}

/** The session was refused. Returns whether there is another one to try. */
function dropSession() {
  if (state.adminToken) {
    state.adminToken = null;
    localStorage.removeItem("adminToken");
    return !!leaderToken;
  }
  leaderToken = null;
  localStorage.removeItem(LEADER_KEY);
  return false;
}

async function post(path, body) {
  const res = await fetch(`${CONFIG.API_URL}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, ok: res.ok, body: await res.json().catch(() => ({})) };
}

/** Log in with a leader's code or the admin code. Throws with a text to show. */
export async function logIn(code) {
  const tooMany = "För många försök. Vänta en minut och försök igen.";
  let res;
  try {
    res = await post("/api/viewer-admin/login", { code });
    if (res.ok && res.body.token) {
      leaderToken = res.body.token;
      localStorage.setItem(LEADER_KEY, leaderToken);
      return;
    }
    if (res.status === 429) throw new Error(tooMany);
    res = await post("/api/auth/verify", { pin: code });
  } catch (err) {
    throw err instanceof TypeError ? new Error("Ingen kontakt med servern. Försök igen.") : err;
  }
  if (res.status === 429) throw new Error(tooMany);
  if (res.ok && res.body.role === "admin" && res.body.adminToken) {
    state.adminToken = res.body.adminToken;
    state.viewerToken = res.body.token;
    localStorage.setItem("adminToken", state.adminToken);
    localStorage.setItem("viewerToken", state.viewerToken);
    return;
  }
  if (res.ok) throw new Error("Det är tittarkoden. Här behövs admin-koden eller din ledarkod.");
  if (res.status >= 500) throw new Error("Servern svarar inte som den ska. Försök igen om en stund.");
  throw new Error("Fel kod. Kontrollera koden och försök igen.");
}

const BY_STATUS = {
  403: "Du har inte behörighet till det här laget.",
  404: "Det finns inte längre. Ladda om sidan.",
  409: "Det går inte medan laget sänder. Försök igen när sändningen är slut.",
  413: "Bilden är för stor.",
  429: "För många försök på kort tid. Vänta en stund.",
};

/** Call /api/viewer-admin. Throws an Error with a Swedish text and a `status`. */
export async function call(method, path, body) {
  let res;
  try {
    res = await fetch(`${CONFIG.API_URL}/api/viewer-admin${path}`, {
      method,
      headers: body === undefined ? headers() : { ...headers(), "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw Object.assign(new Error("Ingen kontakt med servern. Kontrollera anslutningen och försök igen."), { status: 0 });
  }
  if (res.status === 401) {
    if (dropSession()) return call(method, path, body);
    onLoggedOut?.();
    throw Object.assign(new Error("Du har loggats ut. Logga in igen."), { status: 401 });
  }
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) {
    // The server's own text when it is a sentence, not a code like "not_found".
    const said = data?.message || data?.error;
    const text = typeof said === "string" && /\s/.test(said) ? said : BY_STATUS[res.status];
    throw Object.assign(new Error(text || "Något gick fel. Försök igen."), { status: res.status });
  }
  return data;
}

// ============================
// Pictures behind the login
// ============================

/** path → Promise of a blob URL, or null. An <img> cannot send the token. */
const pictures = new Map();

function forgetPictures() {
  pictures.forEach((p) => p.then((url) => url && URL.revokeObjectURL(url)));
  pictures.clear();
}

export function picture(path) {
  if (!pictures.has(path)) {
    pictures.set(path, fetch(`${CONFIG.API_URL}/api/viewer-admin${path}`, { headers: headers() })
      .then((res) => (res.ok ? res.blob() : Promise.reject(new Error(String(res.status)))))
      .then((blob) => URL.createObjectURL(blob))
      .catch(() => { pictures.delete(path); return null; }));
  }
  return pictures.get(path);
}

/** Fill every <img data-pic="path"> inside `el`. */
export function loadPictures(el) {
  el.querySelectorAll("img[data-pic]").forEach(async (img) => {
    const url = await picture(img.dataset.pic);
    if (url) img.src = url;
    else img.closest(".lag-thumb, .lag-cover")?.classList.add("is-missing");
  });
}

/** The team's logo, or its short name on the team colour. */
export function crest(t) {
  if (t.logoUrl) return `<img class="lag-crest" src="${esc(mediaUrl(t.logoUrl))}" alt="">`;
  return `<span class="lag-crest lag-crest-text" style="background:${/^#[0-9a-f]{6}$/i.test(t.color || "") ? t.color : "#444"}" aria-hidden="true">${esc((t.shortName || t.name || "").slice(0, 4))}</span>`;
}

// ============================
// Saying what happened
// ============================

let sayTimer = null;

/** Say something in the open dialog, else at the bottom of the page. Errors stay. */
export function say(text, isError = false) {
  const open = document.querySelector("dialog[open] .lag-say");
  const el = open || document.getElementById("lagSay");
  el.textContent = text;
  el.classList.toggle("is-error", isError);
  if (open) return;
  clearTimeout(sayTimer);
  if (text) sayTimer = setTimeout(() => { el.textContent = ""; }, isError ? 12000 : 5000);
}

/** Run one action behind a button: no double taps, and errors are said. Returns whether it went well. */
export async function run(btn, fn) {
  // Not `disabled`: that would drop the focus, and swap() could not put it back.
  if (btn?.disabled || btn?.getAttribute("aria-busy") === "true") return false;
  btn?.setAttribute("aria-busy", "true");
  try {
    await fn();
    return true;
  } catch (err) {
    // An error without a status is a fault in the page, with a text in English.
    if (err.status === undefined) console.error("[lag]", err);
    say(err.status === undefined ? "Något gick fel. Ladda om sidan och försök igen." : err.message, true);
    return false;
  } finally {
    btn?.removeAttribute("aria-busy");
  }
}

/** Replace the contents of `el` and keep the focus on the same control (its data-k or id). */
export function swap(el, html) {
  const at = el.contains(document.activeElement) ? document.activeElement : null;
  const key = at && (at.dataset.k ? `[data-k="${CSS.escape(at.dataset.k)}"]` : at.id ? `#${CSS.escape(at.id)}` : null);
  el.innerHTML = html;
  if (!at) return;
  const next = key && el.querySelector(key);
  if (next && !next.disabled) next.focus({ preventScroll: true });
  else {
    // The control is gone (a revoked invitation, say): stay in this part of the page.
    el.tabIndex = -1;
    el.focus({ preventScroll: true });
  }
}

// ============================
// Dialogs
// ============================

let dialogNr = 0;

/**
 * A modal dialog. The browser keeps the focus inside, closes on Esc and gives
 * the focus back. Resolves with the dialog's returnValue when it closes.
 */
export function openDialog({ title, html, actions = "", ready }) {
  const id = `lagDialog${++dialogNr}`;
  const d = document.createElement("dialog");
  d.className = "lag-dialog";
  d.setAttribute("aria-labelledby", id);
  d.innerHTML = `
    <h2 id="${id}" tabindex="-1" autofocus>${esc(title)}</h2>
    ${html}
    <p class="lag-say" role="status"></p>
    <div class="lag-actions">${actions}<button type="button" class="lag-btn" data-close>${actions ? "Avbryt" : "Stäng"}</button></div>`;
  document.body.append(d);
  d.querySelector("[data-close]").addEventListener("click", () => d.close(""));
  d.addEventListener("click", (e) => { if (e.target === d) d.close(""); });
  return new Promise((resolve) => {
    d.addEventListener("close", () => { d.remove(); resolve(d.returnValue); });
    d.showModal();
    ready?.(d);
  });
}

/** Ask before something that is hard to undo. */
export async function confirmDialog({ title, html, action, danger = false }) {
  const answer = await openDialog({
    title,
    html,
    actions: `<button type="button" class="lag-btn ${danger ? "lag-btn-danger" : "lag-btn-main"}" data-yes>${esc(action)}</button>`,
    ready: (d) => d.querySelector("[data-yes]").addEventListener("click", () => d.close("yes")),
  });
  return answer === "yes";
}

// ============================
// Times
// ============================

const DAY = { day: "numeric", month: "long", year: "numeric" };

/** "31 maj 2027", with the time unless it is the last minute of the day. */
export function until(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return "okänt datum";
  const day = d.toLocaleDateString("sv-SE", DAY);
  if (d.getHours() === 23 && d.getMinutes() === 59) return `och med ${day}`;
  return `${day} kl. ${clock(d)}`;
}

const clock = (d) => d.toLocaleTimeString("sv-SE", { hour: "2-digit", minute: "2-digit" });

export function moment(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return "";
  const day = d.toLocaleDateString("sv-SE", { day: "numeric", month: "short", year: "numeric" });
  return `${day} kl. ${clock(d)}`;
}

const pad = (n) => String(n).padStart(2, "0");
/** A local date as <input type="date"> has it. */
export const isoDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
/** The last second of a local day, as ISO in UTC. */
export function endOfDay(day) {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d, 23, 59, 59).toISOString();
}

export const pill = (text, kind = "") => `<span class="lag-pill ${kind ? `is-${kind}` : ""}">${esc(text)}</span>`;
