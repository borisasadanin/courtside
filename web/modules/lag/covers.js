// === /lag: covers ===
//
// A team shows its own photo, a picture from SportAlong's library or just the
// club badge. A match can have a photo of its own. Photos are scaled down here
// (which also drops where they were taken) and checked again by the server.

import { formatDate } from "../utils.js";
import { resizePhoto } from "../picture.js";
import { call, confirmDialog, crest, enc, endOfDay, esc, isoDay, lag, loadPictures, pill, run, say, swap, team, until } from "./core.js";
import { fetchMatches, knownMatches, matchTitle } from "./matches.js";

const MAX_PX = 2048;
/** Shorter than this on the short side looks blurred as a cover on a phone. */
const MIN_PX = 720;

let library = null;
let covers = [];
/** The photo being edited: { cover? , dataUrl?, focusX, focusY }. */
let editing = null;
let root = null;
let api = null;

const expired = (c) => !!c.expiresAt && new Date(c.expiresAt) <= new Date();
const isPublished = (c) => !!(c.published || c.publishedAt);
const coverPath = (c) => `/teams/${enc(team().id)}/covers/${enc(c.id)}/image`;
const libraryPath = (l) => `/library/${enc(l.id)}/image`;

/** The team's choice, whichever name the id goes by. */
function choice() {
  const c = team().cover;
  if (!c || !c.kind) return { kind: "auto" };
  if (c.kind === "image") return { kind: "image", id: c.coverId || c.id };
  if (c.kind === "library") return { kind: "library", id: c.libraryId || c.id };
  return { kind: c.kind };
}

export async function renderCovers(el, { reload }) {
  root = el;
  api = { reload };
  editing = null;
  const t = team();
  el.innerHTML = '<section class="lag-card"><h2>Omslag</h2><p class="lag-muted">Hämtar…</p></section>';
  try {
    const [list, lib] = await Promise.all([
      call("GET", `/teams/${enc(t.id)}/covers`),
      library || call("GET", "/library"),
      knownMatches(t.id) || fetchMatches(t.id).catch(() => []),
    ]);
    covers = Array.isArray(list) ? list : list?.covers || [];
    library = lib;
  } catch (err) {
    if (root !== el || lag.tab !== "cover") return;
    el.innerHTML = `<section class="lag-card"><h2>Omslag</h2><p class="lag-note">${esc(err.message)}</p><button type="button" class="lag-btn">Försök igen</button></section>`;
    el.querySelector("button").addEventListener("click", () => renderCovers(el, api));
    return;
  }
  if (lag.tab === "cover" && team()?.id === t.id) draw();
}

async function refresh() {
  covers = await call("GET", `/teams/${enc(team().id)}/covers`).then((l) => (Array.isArray(l) ? l : l?.covers || []));
  await api.reload({ keepPanel: true });
  draw();
}

// ============================
// Previews
// ============================

/** `src` is a finished address, `pic` one behind the login. */
function preview({ src, pic, x = 0.5, y = 0.5, ai = false }) {
  const t = team();
  const m = lag.coverMatchId && (knownMatches(t.id) || []).find((i) => i.id === lag.coverMatchId);
  const name = m?.opponent ? `${t.shortName || t.name} – ${m.opponent}` : t.name;
  const detail = t.about?.detail || "";
  const pos = `object-position:${(x * 100).toFixed(1)}% ${(y * 100).toFixed(1)}%`;
  const img = src || pic ? `<img class="lag-cover-img" alt="" style="${pos}" ${src ? `src="${esc(src)}"` : `data-pic="${esc(pic)}"`}>` : "";
  const colour = /^#[0-9a-f]{6}$/i.test(t.color || "") ? t.color : "#4e230c";
  const one = (kind, label) => `
    <figure class="lag-preview is-${kind}">
      <div class="lag-cover${img ? "" : " is-badge"}" style="--team:${colour}">
        ${img}
        ${ai && kind !== "small" ? '<span class="lag-ai">AI-illustration</span>' : ""}
        <div class="lag-cover-text">${crest(t)}${kind === "small" ? "" : `<strong>${esc(name)}</strong>${detail ? `<span>${esc(detail)}</span>` : ""}`}</div>
      </div>
      <figcaption>${label}</figcaption>
    </figure>`;
  return `<div class="lag-previews" aria-hidden="true">${one("hero", "Omslag i mobilen")}<div>${one("wide", "Liggande kort")}${one("small", "Litet")}</div></div>`;
}

// ============================
// The choices
// ============================

function draw() {
  if (editing) { drawEditor(); return; }
  const t = team();
  const matches = (knownMatches(t.id) || []);
  if (lag.coverMatchId && !matches.some((m) => m.id === lag.coverMatchId)) lag.coverMatchId = null;
  const match = matches.find((m) => m.id === lag.coverMatchId) || null;
  const picked = choice();
  const mine = covers.filter((c) => (match ? c.matchId === match.id : !c.matchId));
  // Of matches that are no longer in the list above: nobody would find them otherwise
  const left = covers.filter((c) => c.matchId && !matches.some((m) => m.id === c.matchId));
  const matchCover = match && mine.find((c) => isPublished(c) && !expired(c) && !c.matchOver);

  // What is shown now, as far as the page can tell.
  const own = covers.find((c) => c.id === picked.id);
  const lib = library.find((l) => l.id === picked.id);
  let now;
  if (matchCover && picked.kind !== "badge") now = { text: "Matchens egen bild visas.", view: { pic: coverPath(matchCover), x: matchCover.focusX, y: matchCover.focusY } };
  else if (picked.kind === "image" && own && isPublished(own) && !expired(own)) now = { text: "Lagets egen bild visas.", view: { pic: coverPath(own), x: own.focusX, y: own.focusY } };
  else if (picked.kind === "library" && lib) now = { text: "En bild ur SportAlongs bibliotek visas.", view: { pic: libraryPath(lib), ai: lib.label === "ai" } };
  else if (picked.kind === "badge") now = { text: "Bara klubbmärket visas. Inga foton används, inte heller för enskilda matcher.", view: {} };
  else if (picked.kind === "image") now = { text: "Lagets bild visas inte längre. En bild ur biblioteket eller klubbmärket visas i stället.", view: null };
  else now = { text: "Inget är valt. SportAlong visar en bild ur biblioteket som passar sporten, annars klubbmärket.", view: null };

  const usedBy = (c) => (match ? isPublished(c) : picked.kind === "image" && picked.id === c.id);
  const photo = (c) => {
    const played = !!c.matchId && (c.matchOver || left.includes(c));
    const old = expired(c) || played;
    const state = played ? pill("Visas inte längre") : old ? pill("Har gått ut", "bad") : isPublished(c) ? pill(usedBy(c) ? "Visas" : "Publicerad", "ok") : pill("Utkast");
    const b = (what, text, main) => `<button type="button" class="lag-btn${main ? " lag-btn-main" : ""}" data-photo="${esc(c.id)}" data-do="${what}" data-k="p-${esc(c.id)}-${what}">${text}</button>`;
    return `
      <li class="lag-row lag-photo">
        <span class="lag-thumb"><img alt="Uppladdat foto" data-pic="${esc(coverPath(c))}" style="object-position:${c.focusX * 100}% ${c.focusY * 100}%"></span>
        <div class="lag-row-main">
          <p>${state}</p>
          ${left.includes(c) ? `<p><strong>${esc(c.match ? matchTitle(c.match) : "Borttagen match")}</strong>${c.match?.date ? `, ${esc(formatDate(c.match.date))}` : ""}</p>` : ""}
          ${played && c.removeOn ? `<p>Raderas automatiskt senast ${esc(formatDate(c.removeOn))}.</p>` : ""}
          <p class="lag-muted">${c.createdAt ? `Uppladdad ${esc(formatDate(String(c.createdAt).slice(0, 10)))}` : ""}${c.expiresAt ? ` · visas till ${esc(until(c.expiresAt))}` : ""}</p>
        </div>
        <div class="lag-actions">
          ${!old && !usedBy(c) ? b("use", isPublished(c) ? "Använd" : "Publicera", true) : ""}
          ${played ? "" : b("edit", "Ändra")}
          ${isPublished(c) && !played ? b("hide", "Avpublicera") : ""}
          ${b("delete", "Ta bort")}
        </div>
      </li>`;
  };
  const pick = (kind, id, thumb, title, text) => {
    const on = picked.kind === kind && (!id || picked.id === id);
    return `
      <li class="lag-row lag-photo">
        ${thumb}
        <div class="lag-row-main"><p><strong>${title}</strong></p><p class="lag-muted">${text}</p></div>
        <div class="lag-actions">${on ? pill("Valt", "ok") : `<button type="button" class="lag-btn" data-pick="${kind}" data-id="${esc(id || "")}" data-k="pick-${kind}-${esc(id || "")}" aria-label="${esc(`Använd: ${title}`)}">Använd</button>`}</div>
      </li>`;
  };

  swap(root, `
    <section class="lag-card">
      <h2>Omslag</h2>
      <p>Bilden visas i SportAlong, bara för dem som har lagets inbjudan.</p>
      <label class="lag-field">Omslag för
        <select id="lagCoverFor">
          <option value="">Hela laget</option>
          ${matches.map((m) => `<option value="${esc(m.id)}"${match?.id === m.id ? " selected" : ""}>${esc(matchTitle(m))}${m.date ? `, ${esc(formatDate(m.date))}` : ""}</option>`).join("")}
        </select>
      </label>
      <p>${esc(match && !matchCover && picked.kind !== "badge" ? `Matchen har ingen egen bild. ${now.text}` : now.text)}</p>
      ${now.view ? preview(now.view) : ""}
    </section>
    <section class="lag-card">
      <h2>${match ? "Bild för matchen" : "Egna bilder"}</h2>
      <label class="lag-btn lag-btn-main lag-file">Ladda upp foto
        <input type="file" id="lagFile" accept="image/*" data-k="file">
      </label>
      ${mine.length ? `<ul class="lag-list">${mine.map(photo).join("")}</ul>` : '<p class="lag-muted">Inga foton än.</p>'}
    </section>
    ${match || !left.length ? "" : `
    <section class="lag-card">
      <h2>Bilder från spelade matcher</h2>
      <p>De visas inte längre för tittare. Ta bort dem här, eller låt dem raderas automatiskt.</p>
      <ul class="lag-list">${left.map(photo).join("")}</ul>
    </section>`}
    ${match ? "" : `
    <section class="lag-card">
      <h2>Utan eget foto</h2>
      <ul class="lag-list">
        ${library.map((l) => pick("library", l.id, `<span class="lag-thumb"><img alt="" data-pic="${esc(libraryPath(l))}"></span>`, `SportAlongs bibliotek${l.sport ? ` · ${esc(sportName(l.sport))}` : ""}`, `${l.label === "ai" ? "AI-illustration. " : ""}${esc(l.description?.sv || "")}`)).join("")}
        ${pick("badge", "", `<span class="lag-thumb is-badge">${crest(t)}</span>`, "Bara klubbmärke", "Aldrig några foton, inte heller för enskilda matcher.")}
        ${pick("auto", "", '<span class="lag-thumb lag-thumb-auto" aria-hidden="true">Auto</span>', "Låt SportAlong välja", "En bild ur biblioteket som passar sporten, annars klubbmärket.")}
      </ul>
    </section>`}`);
  loadPictures(root);
  bind(match);
}

const SPORTS = { basketball: "Basket", basket: "Basket", floorball: "Innebandy", innebandy: "Innebandy", handball: "Handboll", football: "Fotboll", hockey: "Ishockey", volleyball: "Volleyboll" };
const sportName = (s) => SPORTS[s] || s;

async function putChoice(value) {
  await call("PUT", `/teams/${enc(team().id)}/cover`, { choice: value });
}

const patch = (id, body) => call("PATCH", `/teams/${enc(team().id)}/covers/${enc(id)}`, body);

function bind(match) {
  root.querySelector("#lagCoverFor").addEventListener("change", (e) => { lag.coverMatchId = e.target.value || null; draw(); });
  root.querySelector("#lagFile").addEventListener("change", (e) => openFile(e.target));
  root.querySelectorAll("[data-pick]").forEach((b) => b.addEventListener("click", () => run(b, async () => {
    const kind = b.dataset.pick;
    await putChoice(kind === "auto" ? null : kind === "library" ? { kind, libraryId: b.dataset.id } : { kind });
    await refresh();
    say("Omslaget är bytt.");
  })));
  root.querySelectorAll("[data-photo]").forEach((b) => b.addEventListener("click", async () => {
    const c = covers.find((x) => x.id === b.dataset.photo);
    if (b.dataset.do === "edit") {
      editing = { cover: c, focusX: c.focusX ?? 0.5, focusY: c.focusY ?? 0.5 };
      draw();
      return;
    }
    if (b.dataset.do === "delete" && !(await confirmDialog({
      title: "Ta bort bilden?",
      html: "<p>Bilden raderas och går inte att få tillbaka. Används den nu visas ett annat omslag i stället. En pågående sändning påverkas inte.</p>",
      action: "Ta bort",
      danger: true,
    }))) return;
    run(b, async () => {
      if (b.dataset.do === "use") await publish(c.id, match, isPublished(c));
      if (b.dataset.do === "hide") await patch(c.id, { published: false });
      if (b.dataset.do === "delete") await call("DELETE", `/teams/${enc(team().id)}/covers/${enc(c.id)}`);
      await refresh();
      say({ use: "Bilden visas nu.", hide: "Bilden visas inte längre.", delete: "Bilden är borttagen." }[b.dataset.do]);
    });
  }));
}

/** Published, and for a team picture also the one the team has chosen. */
async function publish(id, match, already = false) {
  if (!already) await patch(id, { published: true });
  if (!match) await putChoice({ kind: "image", coverId: id });
}

// ============================
// The editor: crop, rights, last day
// ============================

async function openFile(input) {
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  say("Läser bilden…");
  try {
    const dataUrl = await resizePhoto(file, MAX_PX);
    const img = new Image();
    img.src = dataUrl;
    await img.decode();
    editing = { dataUrl, focusX: 0.5, focusY: 0.5, small: Math.min(img.naturalWidth, img.naturalHeight) < MIN_PX };
    say("");
    draw();
  } catch {
    say("Bilden gick inte att läsa. Välj en JPG, PNG eller WebP. Det tidigare omslaget är kvar.", true);
  }
}

function drawEditor() {
  const e = editing;
  const c = e.cover;
  const matches = knownMatches(team().id) || [];
  const match = matches.find((m) => m.id === lag.coverMatchId) || null;
  const src = e.dataUrl ? `src="${e.dataUrl}"` : `data-pic="${esc(coverPath(c))}"`;
  const max = new Date();
  max.setFullYear(max.getFullYear() + 5);
  root.innerHTML = `
    <section class="lag-card">
      <h2 tabindex="-1" id="lagEditTitle">${c ? "Ändra bilden" : "Nytt foto"}</h2>
      <p class="lag-muted">För ${match ? esc(matchTitle(match).toLowerCase().replace(/^mot/, "matchen mot")) : `hela ${esc(team().name)}`}. ${c ? "" : "Inget visas för tittare förrän du publicerar."}</p>
      ${e.small ? '<p class="lag-note">Bilden är liten och kan se suddig ut på en telefon. Välj gärna en större.</p>' : ""}
      <form novalidate>
        <h3>Vad är viktigast i bilden?</h3>
        <p class="lag-muted">Tryck på bilden, eller använd reglagen. Den punkten syns i alla format.</p>
        <div class="lag-focus" id="lagFocus"><img alt="Fotot du valt" ${src} draggable="false"><span class="lag-focus-dot" aria-hidden="true"></span></div>
        <label class="lag-field">Vågrätt<input type="range" id="lagX" min="0" max="100" step="1" value="${Math.round(e.focusX * 100)}"></label>
        <label class="lag-field">Lodrätt<input type="range" id="lagY" min="0" max="100" step="1" value="${Math.round(e.focusY * 100)}"></label>
        <h3>Så här ser det ut</h3>
        ${preview(e.dataUrl ? { src: e.dataUrl, x: e.focusX, y: e.focusY } : { pic: coverPath(c), x: e.focusX, y: e.focusY })}
        ${match ? '<p class="lag-muted">Bilden visas till och med matchdagen och raderas sedan automatiskt inom en vecka.</p>' : ""}
        <label class="lag-field">Sista dag bilden får visas (frivilligt)
          <input type="date" id="lagUntil" min="${isoDay(new Date())}" max="${isoDay(max)}" value="${c?.expiresAt ? isoDay(new Date(c.expiresAt)) : ""}">
        </label>
        ${c ? "" : `
        <label class="lag-check"><input type="checkbox" id="lagRights" aria-describedby="lagRightsError">
          <span>Vi får använda bilden. Den som tog den har sagt ja, och de som syns (eller deras vårdnadshavare) har sagt ja till att alla med lagets inbjudan ser den.</span></label>
        <p class="lag-error" id="lagRightsError"></p>`}
        <div class="lag-actions">
          ${c ? `<button class="lag-btn lag-btn-main" data-save="keep">Spara</button>${isPublished(c) ? "" : '<button class="lag-btn" data-save="publish">Spara och publicera</button>'}`
            : '<button class="lag-btn lag-btn-main" data-save="publish">Publicera</button><button class="lag-btn" data-save="draft">Spara som utkast</button>'}
          <button type="button" class="lag-btn lag-btn-quiet" id="lagCancel">Avbryt</button>
        </div>
      </form>
    </section>`;
  loadPictures(root);
  root.querySelector("#lagEditTitle").focus({ preventScroll: true });
  root.scrollIntoView({ block: "start" });

  const x = root.querySelector("#lagX");
  const y = root.querySelector("#lagY");
  const dot = root.querySelector(".lag-focus-dot");
  const box = root.querySelector("#lagFocus");
  const show = () => {
    dot.style.left = `${e.focusX * 100}%`;
    dot.style.top = `${e.focusY * 100}%`;
    root.querySelectorAll(".lag-cover-img").forEach((img) => { img.style.objectPosition = `${e.focusX * 100}% ${e.focusY * 100}%`; });
  };
  const fromPointer = (ev) => {
    const r = box.getBoundingClientRect();
    const part = (v) => Math.round(Math.min(1, Math.max(0, v)) * 100) / 100;
    e.focusX = part((ev.clientX - r.left) / r.width);
    e.focusY = part((ev.clientY - r.top) / r.height);
    x.value = e.focusX * 100;
    y.value = e.focusY * 100;
    show();
  };
  // A press or a click-and-drag. A finger that scrolls past does not move it.
  box.addEventListener("click", fromPointer);
  box.addEventListener("pointermove", (ev) => { if (ev.pointerType === "mouse" && ev.buttons === 1) fromPointer(ev); });
  x.addEventListener("input", () => { e.focusX = x.value / 100; show(); });
  y.addEventListener("input", () => { e.focusY = y.value / 100; show(); });
  show();

  const close = () => { editing = null; draw(); root.querySelector("#lagFile")?.focus({ preventScroll: true }); };
  root.querySelector("#lagCancel").addEventListener("click", close);
  root.querySelector("form").addEventListener("submit", (ev) => {
    ev.preventDefault();
    const btn = ev.submitter || root.querySelector("[data-save]");
    const day = root.querySelector("#lagUntil");
    if (day.value && day.value < day.min && day.value !== day.defaultValue) {
      say("Sista dagen har redan varit. Välj en senare dag.", true);
      day.focus();
      return;
    }
    const rights = root.querySelector("#lagRights");
    if (rights && !rights.checked) {
      root.querySelector("#lagRightsError").textContent = "Bekräfta att ni får använda bilden.";
      rights.setAttribute("aria-invalid", "true");
      rights.focus();
      return;
    }
    const expiresAt = day.value ? endOfDay(day.value) : null;
    const buttons = [...root.querySelectorAll("[data-save], #lagCancel")];
    run(null, async () => {
      buttons.forEach((b) => { b.disabled = true; });
      say(c ? "Sparar…" : "Laddar upp…");
      try {
        let id = c?.id || e.savedId;
        if (id) await patch(id, { focusX: e.focusX, focusY: e.focusY, expiresAt });
        else {
          const body = { dataUrl: e.dataUrl, rightsConfirmed: true, focusX: e.focusX, focusY: e.focusY };
          if (match) body.matchId = match.id;
          if (expiresAt) body.expiresAt = expiresAt;
          id = (await call("POST", `/teams/${enc(team().id)}/covers`, body)).id;
          // Should the next step fail, trying again must not upload it twice.
          e.savedId = id;
        }
        if (btn.dataset.save === "publish") await publish(id, match);
      } catch (err) {
        buttons.forEach((b) => { b.disabled = false; });
        throw err.status === 0 ? Object.assign(new Error("Uppladdningen avbröts. Det tidigare omslaget är kvar. Försök igen."), { status: 0 }) : err;
      }
      editing = null;
      await refresh();
      say({ publish: "Bilden är publicerad.", draft: "Utkastet är sparat. Det visas inte för tittare.", keep: "Ändringarna är sparade." }[btn.dataset.save]);
    });
  });
}
