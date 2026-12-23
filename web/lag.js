// === /lag: the club's page for SportAlong ===
//
// Login, the state of the club, which team, and one tab at a time. The parts
// are in modules/lag/. Served only for clubs that use SportAlong; the API
// answers 404 for everyone else.

import { loadClub } from "./modules/club.js";
import { call, confirmDialog, esc, hasSession, isAdmin, lag, logIn, logOut, moment, onSessionEnd, pill, run, say, swap, team } from "./modules/lag/core.js";
import { renderViewers } from "./modules/lag/viewers.js";
import { drawLive, drawMatches, fetchMatches, forgetMatches, renderMatches } from "./modules/lag/matches.js";
import { renderCovers } from "./modules/lag/covers.js";
import { renderAbout } from "./modules/lag/about.js";
import { renderMore } from "./modules/lag/more.js";

const POLL_MS = 15000;
const TEAM_KEY = "lagTeam";
const root = document.getElementById("lagRoot");
const logoutBtn = document.getElementById("lagLogout");
const $ = (id) => document.getElementById(id);

const TABS = { viewers: "Tittare", matches: "Matcher", cover: "Omslag", about: "Om laget" };

// ============================
// Login
// ============================

function showLogin(note = "") {
  Object.assign(lag, { status: null, teamId: null, tab: "viewers", coverMatchId: null });
  forgetMatches();
  document.querySelectorAll("dialog[open]").forEach((d) => d.close(""));
  logoutBtn.classList.add("hidden");
  root.innerHTML = `
    <section class="lag-card lag-login">
      <h2>Logga in</h2>
      <p>För klubbens administratör och lagledare. Använd admin-koden eller din egen ledarkod.</p>
      <form>
        <label class="lag-field">Kod<input type="password" id="lagCode" autocomplete="off" autocapitalize="none" spellcheck="false" required aria-describedby="lagLoginError"></label>
        <p class="lag-error" id="lagLoginError" role="status">${esc(note)}</p>
        <button class="lag-btn lag-btn-main">Logga in</button>
      </form>
    </section>`;
  const input = $("lagCode");
  input.focus();
  root.querySelector("form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = root.querySelector("form button");
    btn.disabled = true;
    $("lagLoginError").textContent = "";
    try {
      await logIn(input.value.trim());
      await start();
    } catch (err) {
      if (!$("lagLoginError")) return;
      $("lagLoginError").textContent = err.message;
      input.select();
      btn.disabled = false;
    }
  });
}

logoutBtn.addEventListener("click", () => { logOut(); showLogin(); });
onSessionEnd(() => showLogin("Du har loggats ut. Logga in igen."));

// ============================
// The state of the club
// ============================

const CENTRAL = {
  pending: ["Väntar på granskning", "warn", "SportAlong granskar klubben innan någon kan titta i appen. Förbered gärna lagen under tiden. Inbjudningar börjar fungera när klubben är godkänd."],
  changes_requested: ["Komplettering krävs", "bad", "SportAlong behöver mer innan klubben kan godkännas. Ingen kan titta i appen än."],
  approved: ["Godkänd", "ok", "Klubben är godkänd. De som är inbjudna kan titta i appen på de matcher ni godkänner."],
  paused: ["Pausad", "bad", "SportAlong har pausat klubben. Ingen kan titta i appen just nu. Inbjudningarna ligger kvar."],
  rejected: ["Avslagen", "bad", "Klubben är inte godkänd för SportAlong. Ingen kan titta i appen."],
  closed: ["Avslutad", "bad", "Klubbens anslutning till SportAlong är avslutad. Ingen kan titta i appen."],
};
const UNKNOWN = ["Okänd status", "warn", "Vi har inte fått något besked från SportAlong. Tills det kommer kan ingen titta i appen."];

function drawCentral() {
  const c = lag.status.central || {};
  const [title, kind, text] = CENTRAL[c.status] || UNKNOWN;
  const html = `
    <h2>SportAlong ${pill(title, kind)}</h2>
    <p>${text}</p>
    ${c.message ? `<div class="lag-note"><strong>Meddelande från SportAlong</strong><p class="lag-quote">${esc(c.message)}</p></div>` : ""}
    ${c.status === "changes_requested" ? `<p>${isAdmin() ? 'Rätta klubbens namn under Utseende eller kontakten under Om inspelningarna i <a href="/">Hantera</a>. Sedan granskas klubben igen av sig själv.' : "Klubbens administratör behöver rätta uppgifterna."}</p>` : ""}
    ${c.confirmedAt ? `<p class="lag-muted">Senaste besked ${esc(moment(c.confirmedAt))}</p>` : ""}`;
  const el = $("lagCentral");
  // The time alone is no reason to redraw while somebody reads.
  const key = JSON.stringify([c.status, c.message]);
  if (el.dataset.key === key) {
    const time = el.querySelector("p:last-child.lag-muted");
    if (time && c.confirmedAt) time.textContent = `Senaste besked ${moment(c.confirmedAt)}`;
    return;
  }
  el.dataset.key = key;
  swap(el, html);
}

const MODELS = {
  off: ["Av", "Ingen kan bjudas in, och tidigare inbjudningar släpper inte in någon."],
  guest: ["Delbar gästinbjudan", "Den som har länken kan titta utan konto till sluttiden, även om länken har skickats vidare."],
  account: ["Kräver konto", "Konton finns inte i SportAlong än. Väljer du det här kan ingen titta i SportAlong tills de finns. Klubbens webb påverkas inte."],
};

function drawModel() {
  const el = $("lagModel");
  const now = MODELS[lag.status.invitationModel] ? lag.status.invitationModel : "off";
  if (!isAdmin()) {
    el.innerHTML = `<h2>Klubbens inbjudningar</h2><p><strong>${MODELS[now][0]}.</strong> ${MODELS[now][1]}</p><p class="lag-muted">Klubbens administratör väljer det här för alla lag.</p>`;
    return;
  }
  // Chosen once and then in the way of the team: folded away when invitations work.
  el.innerHTML = `<details class="lag-fold"${now === "guest" ? "" : " open"}><summary><h2>Klubbens inbjudningar ${pill(MODELS[now][0], now === "guest" ? "ok" : "warn")}</h2></summary>
    <form><fieldset class="lag-choices"><legend class="visually-hidden">Hur får lagen bjuda in tittare?</legend>
      <p class="lag-muted">Gäller alla lag. Lagledarna bjuder in på det sätt du väljer här.</p>
      ${Object.entries(MODELS).map(([k, [title, text]]) => `<label class="lag-choice"><input type="radio" name="model" value="${k}"${k === now ? " checked" : ""}><span><strong>${title}</strong><small>${text}</small></span></label>`).join("")}
    </fieldset><button class="lag-btn lag-btn-main" data-k="model-save" disabled>Spara valet</button></form></details>`;
  const form = el.querySelector("form");
  const btn = form.querySelector("button");
  const chosen = () => form.querySelector("input:checked").value;
  form.addEventListener("change", () => { btn.disabled = chosen() === now; });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const value = chosen();
    const active = lag.status.teams.reduce((n, t) => n + (t.activeInvitations || 0), 0);
    if (now === "guest" && active && !(await confirmDialog({
      title: "Stäng inbjudningarna för hela klubben?",
      html: `<p>Alla tittare i alla lag förlorar åtkomsten i SportAlong direkt, även den som tittar nu. Klubbens webb påverkas inte. ${active === 1 ? "En inbjudan" : `${active} inbjudningar`} slutar släppa in någon så länge valet gäller.</p>`,
      action: "Stäng för alla",
      danger: true,
    }))) return;
    await run(btn, async () => {
      await call("PUT", "/settings", { invitationModel: value });
      await reload();
      say(`Sparat: ${MODELS[value][0]}.`);
    });
  });
}

// ============================
// Team and tabs
// ============================

function drawPicker() {
  const { teams } = lag.status;
  const el = $("lagPicker");
  if (teams.length === 1) { el.innerHTML = `<h2 class="lag-team">${esc(teams[0].name)}${teams[0].onAir ? ` ${pill("Sänder nu", "live")}` : ""}</h2>`; return; }
  const state = (t) => (t.onAir ? " · sänder nu" : t.viewerAccess === "invitation" ? " · endast inbjudan" : t.viewerAccess === "closed" ? " · stängt" : "");
  el.innerHTML = `<label class="lag-field lag-team-field">Lag
    <select id="lagTeam">${teams.map((t) => `<option value="${esc(t.id)}"${t.id === lag.teamId ? " selected" : ""}>${esc(t.name + state(t))}</option>`).join("")}</select></label>`;
  $("lagTeam").addEventListener("change", (e) => {
    lag.teamId = e.target.value;
    lag.coverMatchId = null;
    try { sessionStorage.setItem(TEAM_KEY, lag.teamId); } catch { /* only a convenience */ }
    drawPanel();
  });
}

function drawTabs() {
  const el = $("lagTabs");
  el.innerHTML = Object.entries(TABS).map(([k, text]) => `<button type="button" role="tab" id="lagTab-${k}" aria-controls="lagPanel" data-tab="${k}">${text}</button>`).join("");
  el.addEventListener("click", (e) => { const b = e.target.closest("[data-tab]"); if (b) openTab(b.dataset.tab); });
  el.addEventListener("keydown", (e) => {
    const keys = Object.keys(TABS);
    const at = keys.indexOf(lag.tab);
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: keys.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    openTab(keys[(to + keys.length) % keys.length]);
    $(`lagTab-${lag.tab}`).focus();
  });
}

function openTab(tab) {
  lag.coverMatchId = null;
  lag.tab = tab;
  drawPanel();
}

const matchActions = {
  openCover: (id) => {
    lag.tab = "cover";
    lag.coverMatchId = id;
    drawPanel();
    $("lagTab-cover").focus();
  },
  changed: () => { drawLive($("lagLive"), matchActions); drawMatches(matchActions); },
};

function drawPanel() {
  $("lagTabs").querySelectorAll("[role=tab]").forEach((b) => {
    const on = b.dataset.tab === lag.tab;
    b.setAttribute("aria-selected", String(on));
    b.tabIndex = on ? 0 : -1;
  });
  const el = $("lagPanel");
  el.setAttribute("aria-labelledby", `lagTab-${lag.tab}`);
  // A new element, so that a late answer for the previous tab lands nowhere.
  const box = document.createElement("div");
  el.replaceChildren(box);
  if (lag.tab === "viewers") renderViewers(box, { reload });
  if (lag.tab === "matches") renderMatches(box, matchActions);
  if (lag.tab === "cover") renderCovers(box, { reload });
  if (lag.tab === "about") renderAbout(box, { reload });
}

// ============================
// Start, reload and keep up to date
// ============================

function draw() {
  logoutBtn.classList.remove("hidden");
  root.innerHTML = `
    <div id="lagLive" aria-live="polite"></div>
    <section class="lag-card" id="lagCentral"></section>
    <section class="lag-card" id="lagModel"></section>
    ${lag.status.teams.length ? `
    <div id="lagPicker"></div>
    <div class="lag-tabs" id="lagTabs" role="tablist" aria-label="Inställningar för laget"></div>
    <div id="lagPanel" role="tabpanel"></div>` : `<section class="lag-card"><h2>Inga lag</h2><p>${isAdmin() ? 'Lägg till klubbens egna lag i <a href="/">Hantera</a>, under Lag.' : "Du är inte kopplad till något lag. Be klubbens administratör om hjälp."}</p></section>`}
    <div id="lagMore"></div>
    ${isAdmin() ? '<p class="lag-back"><a href="/">Till klubbens webb</a></p>' : ""}`;
  drawCentral();
  drawModel();
  if (lag.status.teams.length) { drawPicker(); drawTabs(); drawPanel(); }
  renderMore($("lagMore"));
}

async function fetchStatus() {
  const s = await call("GET", "/status");
  s.teams = s.teams || [];
  s.central = s.central || {};
  lag.status = s;
  if (!team()) {
    let saved = null;
    try { saved = sessionStorage.getItem(TEAM_KEY); } catch { /* only a convenience */ }
    lag.teamId = (s.teams.find((t) => t.id === saved) || s.teams.find((t) => t.onAir) || s.teams[0])?.id || null;
  }
}

/** After a change that other parts show too. `keepPanel` leaves the open tab as it is. */
async function reload({ keepPanel = false } = {}) {
  await fetchStatus();
  // The first team was added, or the last one removed, since the page was drawn.
  if (!!$("lagPicker") !== lag.status.teams.length > 0) draw();
  else {
    const at = document.activeElement;
    drawCentral();
    drawModel();
    if ($("lagPicker")) {
      drawPicker();
      if (!keepPanel) drawPanel();
    }
    // The button that was pressed is gone: stay in that part of the page.
    if (at && at !== document.body && !at.isConnected) {
      const part = at.dataset.k === "model-save" ? $("lagModel") : $("lagPanel");
      if (part) { part.tabIndex = -1; part.focus({ preventScroll: true }); }
    }
  }
  refreshLive();
}

/** The matches of the teams that are on air, for the note at the top. */
async function refreshLive() {
  await Promise.all(lag.status.teams.filter((t) => t.onAir).map((t) => fetchMatches(t.id).catch(() => null)));
  if (lag.status && $("lagLive")) drawLive($("lagLive"), matchActions);
}

async function start() {
  try {
    await fetchStatus();
  } catch (err) {
    if (err.status === 401) return;
    logoutBtn.classList.toggle("hidden", !hasSession());
    root.innerHTML = err.status === 404
      ? '<section class="lag-card"><h2>SportAlong är inte påslaget</h2><p>Den här klubben använder inte SportAlong.</p><p><a href="/">Till klubbens webb</a></p></section>'
      : `<section class="lag-card"><h2>Det gick inte att hämta sidan</h2><p>${esc(err.message)}</p><button type="button" class="lag-btn lag-btn-main">Försök igen</button></section>`;
    root.querySelector("button")?.addEventListener("click", start);
    return;
  }
  if (lag.status.enabled === false) {
    root.innerHTML = '<section class="lag-card"><h2>SportAlong är inte påslaget</h2><p>Den här klubben använder inte SportAlong.</p></section>';
    return;
  }
  draw();
  refreshLive();
}

/** Something is being chosen, written or confirmed in the open tab. */
const inUse = (el) => !!document.querySelector("dialog[open]") || el.contains(document.activeElement)
  || [...el.querySelectorAll("input, textarea")].some((i) => i.value !== i.defaultValue || i.checked !== i.defaultChecked);

let polling = false;
/** A match that starts now has to reach the leader without a reload. Nothing being filled in is redrawn. */
async function poll() {
  if (document.hidden || polling || !lag.status?.enabled || !$("lagCentral")) return;
  polling = true;
  try {
    const teams = () => JSON.stringify(lag.status.teams.map((t) => [t.id, t.name, t.onAir, t.viewerAccess]));
    const state = () => JSON.stringify([teams(), lag.status.central.status, lag.status.invitationModel]);
    const [teamsBefore, before] = [teams(), state()];
    await fetchStatus();
    if (!!$("lagPicker") !== lag.status.teams.length > 0) { draw(); return; }
    drawCentral();
    if ($("lagPicker") && teams() !== teamsBefore && document.activeElement?.id !== "lagTeam") drawPicker();
    // "On air" and "not approved" are said in this tab too.
    if (lag.tab === "viewers" && state() !== before && $("lagPanel") && !inUse($("lagPanel"))) drawPanel();
    if (lag.tab === "matches" && team()) await fetchMatches(lag.teamId);
    await refreshLive();
    if (lag.tab === "matches") drawMatches(matchActions, true);
  } catch { /* the next round tries again */ } finally {
    polling = false;
  }
}
setInterval(poll, POLL_MS);
document.addEventListener("visibilitychange", poll);

loadClub();
if (hasSession()) start();
else showLogin();
