// === /lag: which matches the invited may see, and why ===

import { formatDateFull } from "../utils.js";
import { call, confirmDialog, enc, esc, isAdmin, lag, pill, run, say, swap, team } from "./core.js";

/** teamId → its matches, from the last fetch. */
const cache = new Map();

export async function fetchMatches(teamId) {
  const list = await call("GET", `/teams/${enc(teamId)}/matches`);
  cache.set(teamId, list);
  return list;
}

export const knownMatches = (teamId) => cache.get(teamId) || null;

/** Nothing of one login may be left for the next. */
export const forgetMatches = () => cache.clear();

export const matchTitle = (m) => (m.opponent ? `Mot ${m.opponent}` : "Match utan motståndare");

function when(m) {
  if (!m.date) return m.live ? "Inget schema" : "Datum saknas";
  return `${formatDateFull(m.date)}${m.time ? ` kl. ${m.time}` : ""}`;
}

/** Why the match is shown or not, and what can be done about it. */
function reason(m, t) {
  const s = lag.status;
  // The decision is only about SportAlong. Said first, or the team seems hidden when it is not.
  if (!t.viewerAccess) return "Inget är valt för laget under Tittare. Matchen visas och spelas in på klubbens webb som vanligt.";
  if (m.viewerSharing === "denied") return "Ni har valt att inte visa matchen i SportAlong.";
  if (m.otherTeamSharing === "denied") {
    return `${m.opponent || "Det andra laget"} har valt att inte visa matchen i SportAlong. Ett nej från något av klubbens lag gäller. ${isAdmin() ? "Välj det laget överst för att ändra dess beslut." : "Bara det laget eller klubbens administratör kan ändra det."}`;
  }
  if (m.opponentSharing === "denied") {
    return `Motståndaren har sagt nej till att visas. ${isAdmin() ? "Ändra motståndarens besked nedan om det är fel." : "Klubbens administratör kan ändra beskedet om det är fel."}`;
  }
  const agreed = m.viewerSharing === "allowed" ? "Ni har godkänt matchen." : m.otherTeamSharing === "allowed" ? `${m.opponent || "Det andra laget"} har godkänt matchen.` : m.opponentSharing === "allowed" ? "Motståndaren har sagt ja till att visas." : null;
  if (!agreed) return "Motståndarens besked är okänt. Fråga dem, och godkänn matchen om de säger ja.";
  if (m.shown) return agreed;
  if (t.viewerAccess === "closed") return `${agreed} Men laget är stängt för tittare.`;
  if (s.invitationModel !== "guest") return `${agreed} Men klubbens inbjudningar är av.`;
  if (s.central.status !== "approved") return `${agreed} Den visas när klubben är godkänd av SportAlong.`;
  return `${agreed} Men den visas inte just nu.`;
}

/** Approving would help: nobody has said no, and nobody has said yes. */
const undecided = (m) => !m.otherTeamSharing && m.viewerSharing !== "denied" && m.viewerSharing !== "allowed" && m.opponentSharing !== "denied" && m.opponentSharing !== "allowed";

const DONE = { allowed: "Matchen är godkänd.", denied: "Matchen visas inte i SportAlong.", null: "Beslutet är borttaget." };

/** For this team only: in a match between two of the club's own, the other has its own say. */
async function decide(match, value, teamId) {
  await call("PUT", `/matches/${enc(match.id)}/sharing`, { viewerSharing: value, teamId });
}

function row(m, t) {
  const id = esc(m.id);
  const btn = (value, text, main) => `<button type="button" class="lag-btn${main ? " lag-btn-main" : ""}" data-match="${id}" data-value="${value}" data-k="m-${id}-${value}" aria-label="${esc(`${text}: ${matchTitle(m)}`)}">${text}</button>`;
  return `
    <li class="lag-row${m.live ? " is-live" : ""}">
      <div class="lag-row-main">
        <p>${m.live ? pill("Sänder nu", "live") : ""}${m.shown ? pill("Visas i SportAlong", "ok") : pill("Visas inte i SportAlong", t.viewerAccess ? "bad" : "")}</p>
        <p><strong>${esc(matchTitle(m))}</strong></p>
        <p class="lag-muted">${esc(when(m))}</p>
        <p>${esc(reason(m, t))}</p>
      </div>
      <div class="lag-actions">
        ${m.viewerSharing !== "allowed" && m.opponentSharing !== "denied" && (m.opponentSharing !== "allowed" || m.viewerSharing === "denied") ? btn("allowed", "Godkänn", undecided(m)) : ""}
        ${m.viewerSharing !== "denied" ? btn("denied", "Visa inte") : ""}
        ${m.viewerSharing ? btn("null", "Ta bort beslutet") : ""}
        <button type="button" class="lag-btn" data-cover="${id}" data-k="m-${id}-cover" aria-label="${esc(`Omslag: ${matchTitle(m)}`)}">Omslag</button>
      </div>
      ${isAdmin() && m.opponentTeamId ? `
      <label class="lag-field">Stående besked från ${esc(m.opponent || "motståndaren")}
        <select data-opponent="${esc(m.opponentTeamId)}" data-k="m-${id}-opponent">
          <option value="null"${m.opponentSharing ? "" : " selected"}>Okänt</option>
          <option value="allowed"${m.opponentSharing === "allowed" ? " selected" : ""}>Ja, matcher får visas</option>
          <option value="denied"${m.opponentSharing === "denied" ? " selected" : ""}>Nej, visa aldrig</option>
        </select>
      </label>` : ""}
    </li>`;
}

export async function renderMatches(el, { openCover, changed }) {
  const t = team();
  el.innerHTML = '<section class="lag-card"><h2>Matcher</h2><div id="lagMatches"><p class="lag-muted">Hämtar…</p></div></section>';
  const box = el.querySelector("#lagMatches");
  try {
    await fetchMatches(t.id);
  } catch (err) {
    if (!box.isConnected) return;
    box.innerHTML = `<p class="lag-note">${esc(err.message)}</p><button type="button" class="lag-btn">Försök igen</button>`;
    box.querySelector("button").addEventListener("click", () => renderMatches(el, { openCover, changed }));
    return;
  }
  drawMatches({ openCover, changed });
}

let drawn = "";

/** Draw the list from the cache, if the tab is open and something is new. */
export function drawMatches({ openCover, changed }, onlyIfNew = false) {
  const box = document.getElementById("lagMatches");
  const t = team();
  const list = t && knownMatches(t.id);
  if (!box || !list) return;
  const now = JSON.stringify([t.id, list, lag.status.central.status, lag.status.invitationModel, t.viewerAccess]);
  if (onlyIfNew && now === drawn) return;
  // A menu that is open would close under the finger. The next round draws it.
  if (onlyIfNew && box.contains(document.activeElement) && document.activeElement.tagName === "SELECT") return;
  drawn = now;
  const sorted = [...list].sort((a, b) => !!b.live - !!a.live || `${a.date || "9"}${a.time || ""}`.localeCompare(`${b.date || "9"}${b.time || ""}`));
  swap(box, sorted.length
    ? `${t.viewerAccess ? "" : `<p class="lag-note"><strong>${esc(t.name)} är inte dolt.</strong> Inget är valt för laget, så matcherna visas och spelas in på klubbens webb som vanligt. Besluten här gäller bara appen SportAlong. Vill ni dölja laget väljer ni det under Tittare.</p>`}<p>En match visas i SportAlong bara när motståndaren har sagt ja. Utan besked visas den inte.</p><ul class="lag-list">${sorted.map((m) => row(m, t)).join("")}</ul>`
    : `<p class="lag-muted">Inga kommande matcher. ${isAdmin() ? "Lägg in dem under Hantera, Matcher." : "Klubbens administratör lägger in dem."} Startar en sändning utan schema dyker den upp här.</p>`);

  box.querySelectorAll("[data-match]").forEach((b) => b.addEventListener("click", () => run(b, async () => {
    const value = b.dataset.value === "null" ? null : b.dataset.value;
    await decide(list.find((m) => m.id === b.dataset.match), value, t.id);
    await fetchMatches(t.id);
    changed();
    say(DONE[value]);
  })));
  box.querySelectorAll("[data-cover]").forEach((b) => b.addEventListener("click", () => openCover(b.dataset.cover)));
  box.querySelectorAll("[data-opponent]").forEach((s) => s.addEventListener("change", async () => {
    const ok = await run(null, async () => {
      // Arrow keys and a slip of the finger both pass "yes" on the way to "no".
      if (s.value === "allowed" && !(await confirmDialog({
        title: "Har motståndaren sagt ja?",
        html: "<p>Beskedet gäller alla matcher mot dem, även en som sänds nu. De inbjudna kan titta direkt.</p>",
        action: "Ja, de har sagt ja",
      }))) { drawn = ""; drawMatches({ openCover, changed }); return; }
      s.disabled = true;
      await call("PUT", `/opponents/${enc(s.dataset.opponent)}/sharing`, { viewerSharing: s.value === "null" ? null : s.value });
      await fetchMatches(t.id);
      s.disabled = false;
      s.focus();
      changed();
      say("Motståndarens besked är sparat. Det gäller alla matcher mot dem.");
    });
    if (!ok) { drawn = ""; drawMatches({ openCover, changed }); }
  }));
}

// ============================
// On air and not approved: at the very top
// ============================

/**
 * What the leader has to see first: a match that is on air right now and that
 * nobody has decided about. The invited see nothing until it is approved.
 */
export function drawLive(el, { changed }) {
  const s = lag.status;
  const items = s.teams
    .filter((t) => t.onAir && t.viewerAccess === "invitation")
    .flatMap((t) => (knownMatches(t.id) || []).filter((m) => m.live && !m.shown && undecided(m)).map((m) => ({ t, m })));
  const key = JSON.stringify(items.map(({ t, m }) => [t.id, m.id, m.opponent]));
  if (el.dataset.key === key) return;
  el.dataset.key = key;
  swap(el, items.map(({ t, m }) => `
    <section class="lag-card lag-live">
      <h2>${esc(t.name)} sänder nu, men ingen ser matchen</h2>
      <p>${m.opponent ? `Vi har inget besked från ${esc(m.opponent)}.` : "Matchen finns inte i schemat, så motståndaren är okänd."} Godkänn bara om motståndaren har sagt ja till att visas.</p>
      <div class="lag-actions">
        <button type="button" class="lag-btn lag-btn-main" data-live="${esc(m.id)}" data-team="${esc(t.id)}" data-value="allowed" data-k="live-${esc(m.id)}">Godkänn matchen</button>
        <button type="button" class="lag-btn" data-live="${esc(m.id)}" data-team="${esc(t.id)}" data-value="denied">Visa inte</button>
      </div>
    </section>`).join(""));
  el.querySelectorAll("[data-live]").forEach((b) => b.addEventListener("click", () => run(b, async () => {
    await decide({ id: b.dataset.live }, b.dataset.value, b.dataset.team);
    await fetchMatches(b.dataset.team);
    changed();
    const now = knownMatches(b.dataset.team)?.find((m) => m.id === b.dataset.live);
    const its = lag.status.teams.find((x) => x.id === b.dataset.team);
    if (b.dataset.value !== "allowed") say(DONE.denied);
    else if (now?.shown) say("Matchen är godkänd. De inbjudna kan titta nu.");
    else say(now && its ? reason(now, its) : DONE.allowed);
  })));
}
