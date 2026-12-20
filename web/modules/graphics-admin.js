// One editor for the club, a team, or a match. The server owns precedence and
// locked match choices. Previewing an edit never starts playback or reports views.
import { CONFIG } from "./config.js";
import { state } from "./state.js";
import { escapeHtml } from "./utils.js";
import { teamFor, loadTeams, getTeams } from "./teams.js";
import { mountGraphicPreview } from "./graphic-preview.js";

const source = {
  "club-default": "Klubbens val", "team-default": "Lagets val",
  "club-interval": "Klubbens datumregel", "team-interval": "Lagets datumregel",
  match: "Matchens val", locked: "Låst vid matchstart", standard: "Grundinställning",
};

async function request(path = "", method = "GET", body) {
  const response = await fetch(CONFIG.API_URL + "/api/admin/graphics" + path, {
    method,
    headers: { "X-Admin-Token": state.adminToken, ...(body && { "Content-Type": "application/json" }) },
    body: body && JSON.stringify(body),
  });
  if (response.status === 204) return;
  const result = await response.json();
  if (!response.ok) throw new Error(result.message || "Det gick inte att spara grafikvalet.");
  return result;
}

let generation = 0;
let cleanup;

export function closeGraphics() {
  generation++;
  cleanup?.();
  cleanup = null;
}

export async function renderGraphics(selection = "club", message = "") {
  closeGraphics();
  const mine = generation;
  const root = document.getElementById("graphicsAdmin");
  root.textContent = "Hämtar grafik …";
  let data;
  try {
    [data] = await Promise.all([request(), loadTeams()]);
  } catch {
    if (mine === generation) root.textContent = "Kunde inte hämta grafik. Öppna sidan igen för att försöka på nytt.";
    return;
  }
  if (mine !== generation) return;
  const { themes, teams, matches, settings } = data;
  const match = matches.find(m => selection === "matches/" + m.id);
  const team = teams.find(t => selection === "teams/" + t.id);
  if (!team && !match) selection = "club";
  const owner = team ? settings.teams[team.id] : settings.club;
  const saved = match ? settings.matches[match.id] : owner?.theme;
  const locked = match && match.status !== "planned";
  const themeName = id => themes.find(t => t.id === id)?.name ?? "Ärv";
  const field = (tag) => root.querySelector(tag);
  const options = themes.map(t => `<option value="${escapeHtml(t.id)}">${escapeHtml(t.name)}</option>`).join("");
  root.innerHTML = `
    ${CONFIG.OGRAF_ENABLED ? "" : '<p class="graphic-caption">OGraf är avstängt i spelaren. Du kan spara val och förhandsvisa dem här.</p>'}
    <label>Gäller för<select name="scope"><option value="club">Hela klubben</option></select></label>
    <div class="graphic-panel">
      <label>${match ? "Matchens tema" : "Ordinarie tema"}
        <select name="theme"><option value="">Ärv</option>${options}</select>
      </label>
      <p class="graphic-caption" data-saved></p>
      <div class="graphic-toolbar">
        <label><input type="checkbox" name="mobile"> 320 px</label>
        <label><input type="checkbox" name="demo"> Visa testsponsor</label>
      </div>
      <div data-preview></div>
      <div class="graphic-toolbar">
        ${match ? "" : '<label>Prova datum<input type="date" name="date"></label>'}
        <button type="button" class="admin-pair-btn" data-save>Spara tema</button>
      </div>
      <p class="graphic-caption" data-active aria-live="polite"></p>
    </div>
    <p role="status"></p>
    <section data-intervals></section>`;
  const scope = field('[name="scope"]');
  for (const own of teams.filter(t => t.own)) scope.add(new Option("Lag · " + own.name, "teams/" + own.id));
  for (const m of matches) scope.add(new Option(`${m.date} · ${m.ownTeam.name} – ${m.opponent.name}`, "matches/" + m.id));
  scope.value = selection;
  scope.onchange = () => renderGraphics(scope.value);
  const theme = field('[name="theme"]');
  theme.value = saved ?? "";
  const status = field('[role="status"]');
  status.textContent = message;
  const save = field("[data-save]");
  field("[data-saved]").textContent = locked ? "Temat är låst sedan matchstart." :
    `Sparat val · ${themeName(saved)}. Ärv följer övriga regler. Standard är ett eget val.`;
  theme.disabled = !!locked;
  save.hidden = !!locked;
  const date = field('[name="date"]');
  const preview = field("[data-preview]");
  const active = field("[data-active]");
  const mobile = field('[name="mobile"]');
  const demo = field('[name="demo"]');
  const pair = {
    own: teamFor(match?.ownTeam.name || team?.name || getTeams().find(t => t.own)?.name || "Hemma"),
    opponent: teamFor(match?.opponent.name || getTeams().find(t => !t.own)?.name || "Borta"),
  };

  let drawNumber = 0;
  async function draw() {
    const n = ++drawNumber;
    const choice = match ? { matchId: match.id, theme: theme.value || null }
      : { teamId: team?.id, date: date.value || undefined, defaultTheme: theme.value || null };
    try {
      const resolved = await request("/preview", "POST", choice);
      if (mine !== generation || n !== drawNumber) return;
      if (date && !date.value) date.value = resolved.date;
      if (resolved.locked) {
        theme.value = resolved.theme;
        theme.disabled = save.hidden = true;
      }
      const edited = !resolved.locked && theme.value !== (saved ?? "");
      const value = resolved.theme;
      active.textContent = `${resolved.date} · ${source[resolved.source]} · ${themeName(resolved.theme)}` +
        (edited ? " · Ej sparat" : "");
      preview.classList.toggle("graphic-narrow", mobile.checked);
      cleanup?.();
      cleanup = mountGraphicPreview(preview, {
        theme: value, teams: pair, version: resolved.version,
        sponsor: demo.checked ? {
          id: "demo", name: "Exempelsponsor", accent: "#ce9335", variant: "classic",
          logoUrl: new URL("/graphics/demo.svg", location.href).href,
        } : null,
      });
    } catch (err) {
      if (mine === generation && n === drawNumber) active.textContent = err.message;
    }
  }
  for (const el of [theme, mobile, demo, date]) if (el) el.onchange = draw;
  draw();

  async function change(button, path, method, body) {
    button.disabled = true;
    status.textContent = "";
    try {
      await request("/" + selection + path, method, body);
      if (mine === generation) await renderGraphics(selection, "Grafiken har sparats.");
    } catch (err) {
      button.disabled = false;
      if (mine === generation) {
        status.textContent = err.message;
        status.scrollIntoView({ block: "nearest" });
      }
    }
  }
  save.onclick = () => change(save, match ? "" : "/default", "PUT", { theme: theme.value || null });
  if (match) return;

  const rules = field("[data-intervals]");
  rules.innerHTML = `<h3>Datumregler</h3><p class="graphic-caption">Båda datumen ingår. Välj nya datum varje år. Tidszon ${escapeHtml(data.timezone)}.</p>`;
  for (const rule of [...(owner?.intervals || []), null]) {
    const form = document.createElement("form");
    form.className = "graphic-panel";
    form.innerHTML = `
      <label>${rule ? "Tema" : "Nytt intervall"}<select name="theme">${options}</select></label>
      <div class="graphic-toolbar">
        <label>Från<input type="date" name="from" required></label>
        <label>Till<input type="date" name="to" required></label>
      </div>
      <div class="graphic-toolbar">
        <button type="submit" class="admin-pair-btn">${rule ? "Spara intervall" : "Lägg till intervall"}</button>
        ${rule ? '<button type="button" class="device-revoke">Ta bort</button>' : ""}
      </div>`;
    const path = "/intervals" + (rule ? "/" + encodeURIComponent(rule.id) : "");
    if (rule) {
      for (const name of ["theme", "from", "to"]) form.elements.namedItem(name).value = rule[name];
      const remove = form.querySelector('[type="button"]');
      remove.onclick = () => {
        if (confirm("Ta bort datumregeln?")) change(remove, path, "DELETE");
      };
    }
    form.onsubmit = event => {
      event.preventDefault();
      change(form.querySelector('[type="submit"]'), path, rule ? "PUT" : "POST", Object.fromEntries(new FormData(form)));
    };
    rules.append(form);
  }
}
