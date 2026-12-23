// === /lag: leaders, reports and the log ===

import { copyText } from "../utils.js";
import { call, confirmDialog, enc, esc, isAdmin, lag, moment, openDialog, run, say, swap } from "./core.js";
import { who } from "./viewers.js";

const teamName = (id) => lag.status.teams.find((t) => t.id === id)?.name || "Borttaget lag";

/** Three folded parts. Each is fetched when it is opened. */
export function renderMore(el) {
  el.innerHTML = `
    ${isAdmin() ? '<details class="lag-card lag-fold" data-part="leaders"><summary><h2>Lagledare</h2></summary><div></div></details>' : ""}
    <details class="lag-card lag-fold" data-part="reports"><summary><h2>Rapporter från tittare</h2></summary><div></div></details>
    <details class="lag-card lag-fold" data-part="log"><summary><h2>Senaste besluten</h2></summary><div></div></details>`;
  const parts = { leaders: drawLeaders, reports: drawReports, log: drawLog };
  el.querySelectorAll("details").forEach((d) => d.addEventListener("toggle", () => {
    if (d.open) load(d.querySelector("div"), parts[d.dataset.part]);
  }));
}

async function load(box, draw) {
  if (!box.innerHTML) box.innerHTML = '<p class="lag-muted">Hämtar…</p>';
  try {
    await draw(box);
  } catch (err) {
    if (!box.isConnected) return;
    box.innerHTML = `<p class="lag-note">${esc(err.message)}</p><button type="button" class="lag-btn">Försök igen</button>`;
    box.querySelector("button").addEventListener("click", () => load(box, draw));
  }
}

// --- Leaders ---

async function drawLeaders(box) {
  const leaders = await call("GET", "/leaders");
  swap(box, `
    <p>En lagledare loggar in här med en egen kod. Den når bara sina lag, aldrig klubbens övriga inställningar.</p>
    ${leaders.length ? `<ul class="lag-list">${leaders.map((l) => `
      <li class="lag-row"><div class="lag-row-main"><p><strong>${esc(l.name)}</strong></p><p class="lag-muted">${esc((l.teamIds || []).map(teamName).join(", ") || "Inga lag")}</p></div>
      <div class="lag-actions"><button type="button" class="lag-btn" data-remove="${esc(l.id)}" data-k="l-${esc(l.id)}" aria-label="${esc(`Ta bort ${l.name}`)}">Ta bort</button></div></li>`).join("")}</ul>` : '<p class="lag-muted">Inga lagledare än.</p>'}
    <form>
      <h3>Lägg till lagledare</h3>
      <label class="lag-field">Namn<input type="text" id="lagLeaderName" maxlength="60" required autocomplete="off"></label>
      <fieldset class="lag-checks"><legend>Lag</legend>
        ${lag.status.teams.map((t) => `<label class="lag-check"><input type="checkbox" name="team" value="${esc(t.id)}"${lag.status.teams.length === 1 ? " checked" : ""}><span>${esc(t.name)}</span></label>`).join("")}
      </fieldset>
      <button class="lag-btn lag-btn-main" data-k="leader-add">Lägg till</button>
    </form>`);
  box.querySelectorAll("[data-remove]").forEach((b) => b.addEventListener("click", async () => {
    const l = leaders.find((x) => x.id === b.dataset.remove);
    if (!(await confirmDialog({
      title: `Ta bort ${l.name}?`,
      html: "<p>Koden slutar gälla och ledaren loggas ut. Inbjudningar som ledaren har skapat fortsätter att gälla. Spärra dem under laget om de också ska bort.</p>",
      action: "Ta bort",
      danger: true,
    }))) return;
    run(b, async () => { await call("DELETE", `/leaders/${enc(l.id)}`); await drawLeaders(box); say("Lagledaren är borttagen."); });
  }));
  box.querySelector("form").addEventListener("submit", (e) => {
    e.preventDefault();
    const name = box.querySelector("#lagLeaderName").value.trim();
    const teamIds = [...box.querySelectorAll("input[name=team]:checked")].map((i) => i.value);
    if (!name || !teamIds.length) { say(name ? "Välj minst ett lag." : "Skriv ledarens namn.", true); return; }
    run(box.querySelector("form button"), async () => {
      const { code } = await call("POST", "/leaders", { name, teamIds });
      await drawLeaders(box);
      showCode(name, code);
    });
  });
}

function showCode(name, code) {
  return openDialog({
    title: `Kod till ${name}`,
    html: `<p>Koden visas bara nu. Ge den till ledaren på ett säkert sätt.</p>
      <p class="lag-code">${esc(code)}</p>
      <p class="lag-muted">Ledaren loggar in på ${esc(`${location.host}/lag`)}. Tappas koden bort tar du bort ledaren och lägger till igen.</p>`,
    actions: '<button type="button" class="lag-btn lag-btn-main" data-copy>Kopiera koden</button>',
    ready: (d) => {
      d.querySelector("[data-close]").textContent = "Klar";
      d.querySelector("[data-copy]").addEventListener("click", async () => {
        const ok = await copyText(code);
        say(ok ? "Koden är kopierad." : "Det gick inte att kopiera. Skriv av koden.", !ok);
      });
    },
  });
}

// --- Reports ---

const KINDS = { problem: "Tekniskt problem", privacy: "Integritet", other: "Annat" };

async function drawReports(box) {
  const reports = await call("GET", "/reports");
  swap(box, reports.length ? `<ul class="lag-list">${reports.map((r) => `
    <li class="lag-row${r.kind === "privacy" ? " is-live" : ""}"><div class="lag-row-main">
      <p><strong>${esc(KINDS[r.kind] || "Rapport")}</strong></p>
      <p class="lag-muted">${esc(moment(r.at || r.createdAt))}${r.teamId ? ` · ${esc(teamName(r.teamId))}` : ""}</p>
      <p class="lag-quote">${esc(r.message) || "Inget meddelande."}</p></div>
      <div class="lag-actions"><button type="button" class="lag-btn" data-done="${esc(r.id)}" data-k="r-${esc(r.id)}">Ta bort</button></div></li>`).join("")}</ul>`
    : '<p class="lag-muted">Inga rapporter.</p>');
  box.querySelectorAll("[data-done]").forEach((b) => b.addEventListener("click", async () => {
    if (!(await confirmDialog({ title: "Ta bort rapporten?", html: "<p>Gör det när den är hanterad. Den går inte att få tillbaka.</p>", action: "Ta bort", danger: true }))) return;
    run(b, async () => { await call("DELETE", `/reports/${enc(b.dataset.done)}`); await drawReports(box); say("Rapporten är borttagen."); });
  }));
}

// --- The log ---

const VALUES = { invitation: "endast inbjudan", closed: "stängt", allowed: "godkänd", denied: "visas inte", guest: "delbar gästinbjudan", account: "kräver konto", off: "av", true: "ja", false: "nej" };
const value = (v) => (v === null || v === undefined || v === "" ? "inget val" : typeof v === "object" ? "nytt val" : VALUES[v] || (/^[0-9a-f-]{12,}$/i.test(v) ? "nytt val" : String(v)));

/** Actions the server may write, by how they start. An unknown one is shown as it is. */
const ACTIONS = [
  [/invitation.*(revok|delet)/i, "Inbjudan spärrad"],
  [/invitation.*creat|invite/i, "Inbjudan skapad"],
  [/model|settings/i, "Klubbens inbjudningar"],
  [/leader.*(delet|remov)/i, "Lagledare borttagen"],
  [/leader/i, "Lagledare tillagd"],
  [/access/i, "Vem får se"],
  [/opponent/i, "Motståndarens besked"],
  [/sharing|match/i, "Matchen"],
  [/cover.*(delet|remov)/i, "Omslagsbild borttagen"],
  [/cover.*(upload|creat|add)/i, "Omslagsbild uppladdad"],
  [/cover/i, "Omslag"],
  [/about/i, "Om laget"],
  [/report/i, "Rapport borttagen"],
];

async function drawLog(box) {
  const log = await call("GET", "/log");
  swap(box, log.length ? `<ul class="lag-log">${log.map((e) => {
    const name = ACTIONS.find(([re]) => re.test(e.action))?.[1] || e.action;
    const change = e.from !== undefined || e.to !== undefined ? `: ${value(e.from)} → ${value(e.to)}` : "";
    return `<li><span class="lag-muted">${esc(moment(e.at))}</span><span>${esc(name)}${esc(change)}</span><span class="lag-muted">${e.teamId ? `${esc(teamName(e.teamId))} · ` : ""}${esc(who(e.by))}</span></li>`;
  }).join("")}</ul>` : '<p class="lag-muted">Inga beslut än.</p>');
}
