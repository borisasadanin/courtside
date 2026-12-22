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

export async function renderGraphics(selection = "club", message = "", pendingLayout) {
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
  const isClub = selection === "club";
  let savedLayout = settings.layout === "right" ? "right" : "corner";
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
      ${isClub ? `
        <label>Placering av resultattavlan
          <select name="layout">
            <option value="corner">Nere till vänster (standard)</option>
            <option value="right">Högerpanel</option>
          </select>
        </label>
        <p class="graphic-caption">Gäller äldre grafikläge för nya matcher. Kamerastyrda matcher styrs av fotografen. Högerpanelen tar 14 % av spelarens bredd. Hela matchbilden syns bredvid.</p>
      ` : ""}
      <div class="graphic-toolbar">
        <label><input type="checkbox" name="large"> Stor resultatskylt</label>
        <label><input type="checkbox" name="mobile"> 320 px</label>
        <label><input type="checkbox" name="demo"> Visa testsponsor</label>
      </div>
      <div data-preview></div>
      <div class="graphic-toolbar">
        ${match ? "" : '<label>Prova datum<input type="date" name="date"></label>'}
        <button type="button" class="admin-pair-btn" data-save>Spara tema</button>
        ${isClub ? '<button type="button" class="admin-pair-btn" data-save-layout disabled>Spara placering</button>' : ""}
      </div>
      <p class="graphic-caption" data-active aria-live="polite"></p>
      ${isClub ? '<p class="graphic-caption" data-layout-status role="status" hidden></p>' : ""}
    </div>
    <p role="status"></p>
    <section data-cards></section>
    <section data-intervals></section>`;
  const scope = field('[name="scope"]');
  for (const own of teams.filter(t => t.own)) scope.add(new Option("Lag · " + own.name, "teams/" + own.id));
  for (const m of matches) scope.add(new Option(`${m.date} · ${m.ownTeam.name} – ${m.opponent.name}`, "matches/" + m.id));
  scope.value = selection;
  scope.onchange = () => renderGraphics(scope.value);
  const theme = field('[name="theme"]');
  theme.value = saved ?? "";
  const status = field(':scope > [role="status"]');
  status.textContent = message;
  const save = field("[data-save]");
  field("[data-saved]").textContent = locked ? "Temat och placeringen är låsta sedan matchstart." :
    `Sparat val · ${themeName(saved)}. Ärv följer övriga regler. Standard är ett eget val.`;
  theme.disabled = !!locked;
  save.hidden = !!locked;
  const date = field('[name="date"]');
  const preview = field("[data-preview]");
  const active = field("[data-active]");
  const mobile = field('[name="mobile"]');
  const large = field('[name="large"]');
  const demo = field('[name="demo"]');
  const layout = field('[name="layout"]');
  if (layout) layout.value = pendingLayout ?? savedLayout;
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
      const right = (layout?.value ?? resolved.layout) === "right";
      const placement = right ? "Högerpanel" : "Nere till vänster";
      const editedLayout = layout && layout.value !== savedLayout;
      active.textContent = `${resolved.date} · ${source[resolved.source]} · ${themeName(resolved.theme)}` +
        (edited ? " (ej sparat)" : "") + ` · ${placement}` + (editedLayout ? " (ej sparad)" : "");
      preview.classList.toggle("graphic-narrow", mobile.checked);
      cleanup?.();
      cleanup = mountGraphicPreview(preview, {
        theme: resolved.theme, teams: pair, version: resolved.version, large: large.checked, rail: right,
        sponsor: demo.checked ? {
          id: "demo", name: "Exempelsponsor", accent: "#ce9335", variant: "classic",
          logoUrl: new URL("/graphics/demo.svg", location.href).href,
        } : null,
      });
    } catch (err) {
      if (mine === generation && n === drawNumber) active.textContent = err.message;
    }
  }
  for (const el of [theme, mobile, large, demo, date]) if (el) el.onchange = draw;
  if (layout) {
    const saveLayout = field("[data-save-layout]");
    const layoutStatus = field("[data-layout-status]");
    saveLayout.disabled = layout.value === savedLayout;
    layout.onchange = () => {
      saveLayout.disabled = layout.value === savedLayout;
      layoutStatus.textContent = "";
      layoutStatus.hidden = true;
      draw();
    };
    saveLayout.onclick = async () => {
      saveLayout.disabled = layout.disabled = true;
      layoutStatus.textContent = "";
      layoutStatus.hidden = false;
      try {
        const result = await request("/layout", "PUT", { layout: layout.value });
        if (mine !== generation) return;
        savedLayout = layout.value = result.layout;
        layoutStatus.textContent = "Placeringen har sparats för nya matcher.";
        draw();
      } catch (err) {
        if (mine === generation) layoutStatus.textContent = err.message;
      } finally {
        if (mine === generation) {
          layout.disabled = false;
          saveLayout.disabled = layout.value === savedLayout;
        }
      }
    };
  }
  draw();

  async function change(button, path, method, body) {
    button.disabled = true;
    status.textContent = "";
    try {
      await request("/" + selection + path, method, body);
      // A theme or date save rebuilds the editor. Keep the separate layout draft.
      const draft = layout && layout.value !== savedLayout ? layout.value : undefined;
      if (mine === generation) await renderGraphics(selection, "Grafiken har sparats.", draft);
    } catch (err) {
      button.disabled = false;
      if (mine === generation) {
        status.textContent = err.message;
        status.scrollIntoView({ block: "nearest" });
      }
    }
  }
  save.onclick = () => change(save, match ? "" : "/default", "PUT", { theme: theme.value || null });
  if (isClub) {
    cardControls(field("[data-cards]"), settings.periodCard, data.streams || []);
  }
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

// Keep on-air actions separate from the preview. Refreshing the stream list
// must not discard an editor's unsaved theme or date choices.
function cardControls(panel, enabled, streams) {
  panel.innerHTML = `
    <h3>Stor resultatskylt</h3>
    <div class="graphic-panel">
      <p class="graphic-caption">Visa lagens fullständiga namn, ställningen och eventuell resultatsponsor i tio sekunder. Skylten följer med i reprisen.</p>
      <div class="graphic-toolbar">
        <label><input type="checkbox" name="periodCard"> Visa vid varje periodstart</label>
      </div>
      <p class="graphic-caption" data-period-status aria-live="polite">Gäller äldre grafikläge när tavlan skickar periodnummer. Kamerastyrda matcher styrs av fotografen.</p>
      <label>Pågående sändning<select name="cardStream"></select></label>
      <div class="graphic-toolbar">
        <button type="button" class="admin-pair-btn" data-show-card>Visa i sändningen · 10 s</button>
        <button type="button" class="admin-pair-btn" data-refresh-streams>Uppdatera listan</button>
      </div>
      <p class="graphic-caption" data-card-status aria-live="polite"></p>
    </div>`;
  const field = selector => panel.querySelector(selector);
  const period = field('[name="periodCard"]');
  const periodStatus = field("[data-period-status]");
  const stream = field('[name="cardStream"]');
  const show = field("[data-show-card]");
  const refresh = field("[data-refresh-streams]");
  const status = field("[data-card-status]");
  period.checked = enabled === true;
  period.onchange = async () => {
    period.disabled = true;
    try {
      const saved = await request("/period-card", "PUT", { enabled: period.checked });
      period.checked = saved.enabled;
      periodStatus.textContent = saved.enabled
        ? "Sparat. Nya matcher visar skylten när tavlan skickar ett nytt periodnummer."
        : "Sparat. Automatisk visning är av för nya matcher.";
    } catch (err) {
      period.checked = !period.checked;
      periodStatus.textContent = err.message;
    } finally {
      period.disabled = false;
    }
  };

  let currentStreams = [];
  function setStreams(list) {
    currentStreams = list;
    const previous = stream.value;
    stream.replaceChildren(new Option(list.length ? "Välj sändning" : "Ingen pågående sändning", ""));
    for (const item of list) stream.add(new Option(item.own + " – " + item.opponent + (item.cameraControlled ? " · Fotografen styr" : ""), item.id));
    if (list.some(item => item.id === previous)) stream.value = previous;
    else if (list.length === 1) stream.selectedIndex = 1;
    stream.disabled = !list.length;
    stream.onchange();
  }
  stream.onchange = () => {
    const cameraControlled = currentStreams.find(item => item.id === stream.value)?.cameraControlled;
    show.disabled = !stream.value || !CONFIG.OGRAF_ENABLED || cameraControlled;
    status.textContent = !CONFIG.OGRAF_ENABLED ? "OGraf är avstängt i spelaren." :
      cameraControlled ? "Fotografen styr grafiken i den här matchen. Webbens resultatskylt är avstängd." :
      stream.value ? "Använder sändningens sparade tema och aktuella matchdata." : "";
  };
  setStreams(streams);
  refresh.onclick = async () => {
    show.disabled = refresh.disabled = stream.disabled = true;
    try {
      setStreams((await request()).streams || []);
    } catch (err) {
      status.textContent = err.message;
    } finally {
      refresh.disabled = false;
    }
  };
  show.onclick = async () => {
    const id = stream.value;
    if (!id || show.disabled) return;
    show.disabled = refresh.disabled = stream.disabled = true;
    status.textContent = "Lägger in skylten …";
    try {
      await request("/streams/" + encodeURIComponent(id) + "/card", "POST");
      status.textContent = "Skylten är inlagd. Den visas när tittarna når den här delen av matchen.";
    } catch (err) {
      status.textContent = err.message;
    } finally {
      show.disabled = refresh.disabled = stream.disabled = false;
    }
  };
}
