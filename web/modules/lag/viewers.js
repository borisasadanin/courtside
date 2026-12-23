// === /lag: who may watch, and the invitations ===

import { qrSvg } from "../qr.js";
import { copyText } from "../utils.js";
import { call, confirmDialog, enc, endOfDay, esc, isAdmin, isoDay, lag, moment, openDialog, pill, run, say, swap, team, until } from "./core.js";

const ACCESS = {
  invitation: {
    title: "Endast inbjudan",
    text: "Den som har en inbjudan från laget kan titta direkt i appen SportAlong, på de matcher ni godkänner.",
  },
  closed: {
    title: "Stängt",
    text: "Ingen tittare kommer in, inte heller med en inbjudan.",
  },
};

const NOTE = `Båda valen betyder också: <strong>inget spelas in</strong>, så det blir inga repriser, klipp eller bilder. <strong>Laget döljs på klubbens webb</strong>, med matcher, sändningar och äldre filmer. Administratörer och kopplade kameror ser fortfarande allt.`;

const UNKNOWN = `<strong>Välj rätt lag i kameran.</strong> Så länge något lag i klubben har ett av valen ovan gäller samma sak för sändningar där kameran inte har valt ett av klubbens lag: de döljs på klubbens webb och spelas inte in.`;

/** `reload` fetches the status again and draws the page. */
export function renderViewers(el, { reload }) {
  const t = team();
  el.innerHTML = `
    <section class="lag-card" id="lagAccess"></section>
    <section class="lag-card" id="lagInvites"><h2>Bjud in tittare</h2><p class="lag-muted">Hämtar…</p></section>`;
  renderAccess(el.querySelector("#lagAccess"), t, reload);
  renderInvites(el.querySelector("#lagInvites"), t, reload);
}

function renderAccess(el, t, reload) {
  const now = t.viewerAccess;
  el.innerHTML = `
    <form>
      <fieldset class="lag-choices">
        <legend><h2>Vem får se ${esc(t.name)}</h2></legend>
        ${now ? "" : '<p class="lag-note">Inget är valt. Ingen kommer in via SportAlong, och laget visas på klubbens webb som vanligt.</p>'}
        ${Object.entries(ACCESS).map(([value, a]) => `
          <label class="lag-choice">
            <input type="radio" name="access" value="${value}"${now === value ? " checked" : ""}>
            <span><strong>${a.title}</strong><small>${a.text}</small></span>
          </label>`).join("")}
      </fieldset>
      <p class="lag-muted">${NOTE}</p>
      <p class="lag-note">${UNKNOWN}</p>
      ${t.onAir ? '<p class="lag-note">Laget sänder nu. Valet kan ändras när sändningen är slut.</p>' : ""}
      <button class="lag-btn lag-btn-main" data-k="access-save" disabled>Spara valet</button>
    </form>`;
  const form = el.querySelector("form");
  const save = form.querySelector("button");
  const chosen = () => form.querySelector("input:checked")?.value;
  form.addEventListener("change", () => { save.disabled = !!team()?.onAir || chosen() === now; });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const value = chosen();
    if (!value || value === now) return;
    if (!now && !(await confirmDialog({
      title: `Byt till ${ACCESS[value].title.toLowerCase()}?`,
      html: `<p>${esc(t.name)} försvinner från klubbens webb för alla utom administratörer. Det gäller även lagets äldre repriser och klipp.</p><p>Kommande matcher spelas inte in.</p><p><strong>Det går inte att ångra här.</strong> Ni kan byta mellan Endast inbjudan och Stängt, men laget kan inte visas på klubbens webb igen.</p>`,
      action: "Byt",
    }))) return;
    if (now === "invitation" && team().activeInvitations > 0 && !(await confirmDialog({
      title: "Stäng för alla tittare?",
      html: "<p>Alla som har en inbjudan förlorar åtkomsten direkt. Inbjudningarna ligger kvar och fungerar igen om du öppnar laget innan de går ut.</p>",
      action: "Stäng laget",
      danger: true,
    }))) return;
    await run(save, async () => {
      await call("PUT", `/teams/${enc(t.id)}/access`, { viewerAccess: value });
      await reload();
      say(`Sparat: ${ACCESS[value].title}.`);
    });
  });
}

// ============================
// Invitations
// ============================

const WARNING = "Alla som har länken kan se lagets godkända sändningar tills den går ut, även den som får den vidarebefordrad. Skicka den bara till dem som ska titta, och be dem att inte dela den vidare.";

/** The preset ends: end of the season (31 May), a month, or a date. */
function presets(now = new Date()) {
  let season = new Date(now.getFullYear(), 4, 31, 23, 59, 59);
  // At least an hour left, or it is next year's.
  if (season - now < 3600e3) season = new Date(now.getFullYear() + 1, 4, 31, 23, 59, 59);
  const month = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  const last = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  month.setDate(Math.min(now.getDate(), last));
  const max = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 365);
  // Late in the evening today is over too soon to be a valid end.
  const min = new Date(now.getTime() + 3600e3);
  return { season: isoDay(season), month: isoDay(month), min: isoDay(min), max: isoDay(max) };
}

/** Why an invitation would let nobody in, or null. `stop` = nothing to create yet. */
function obstacle(t) {
  const s = lag.status;
  if (s.invitationModel === "account") {
    return { stop: true, text: "Klubben kräver konto, men konton finns inte i SportAlong än. Därför kan ingen titta i SportAlong tills vidare. Klubbens webb påverkas inte." };
  }
  if (s.invitationModel !== "guest") {
    return { stop: true, text: isAdmin() ? "Klubbens inbjudningar är av. Slå på delbar gästinbjudan längst upp på sidan först." : "Klubbens inbjudningar är av. Be klubbens administratör slå på dem." };
  }
  if (t.viewerAccess !== "invitation") return { stop: true, text: "Välj Endast inbjudan här ovanför först. Sedan kan du bjuda in." };
  if (s.central.status !== "approved") return { stop: false, text: "Du kan skapa inbjudningar nu, men de släpper inte in någon förrän klubben är godkänd av SportAlong." };
  return null;
}

/** Keep the number that the warnings use right until the next status. */
function count(t, by) {
  const now = lag.status?.teams.find((x) => x.id === t.id);
  if (now) now.activeInvitations = Math.max(0, (now.activeInvitations || 0) + by);
}

const STATUS = { active: ["Gäller", "ok"], expired: ["Har gått ut", ""], revoked: ["Spärrad", "bad"] };

async function renderInvites(el, t, reload) {
  let list;
  try {
    list = await call("GET", `/teams/${enc(t.id)}/invitations`);
  } catch (err) {
    if (!el.isConnected) return;
    el.innerHTML = `<h2>Bjud in tittare</h2><p class="lag-note">${esc(err.message)}</p><button class="lag-btn" type="button">Försök igen</button>`;
    el.querySelector("button").addEventListener("click", () => renderInvites(el, t, reload));
    return;
  }
  if (!el.isConnected) return;
  list = [...list].sort((a, b) => (b.status === "active") - (a.status === "active") || String(b.createdAt).localeCompare(String(a.createdAt)));
  const why = obstacle(t);
  const p = presets();
  const active = list.filter((i) => i.status === "active");
  const ended = list.filter((i) => i.status !== "active");

  const row = (i) => `
    <li class="lag-row">
      <div class="lag-row-main">
        <p>${pill(...(STATUS[i.status] || ["Okänd", ""]))}</p>
        <p><strong>${i.status === "revoked" && i.revokedAt ? `Spärrad ${esc(moment(i.revokedAt))}` : i.status === "active" ? `Till ${esc(until(i.expiresAt))}` : `Gällde till ${esc(until(i.expiresAt))}`}</strong></p>
        <p class="lag-muted">Skapad ${esc(moment(i.createdAt))}${i.createdBy ? ` av ${esc(who(i.createdBy))}` : ""}</p>
      </div>
      ${i.status === "active" ? `<div class="lag-actions">
        ${i.link ? `<button type="button" class="lag-btn lag-btn-main" data-share="${esc(i.id)}" data-k="share-${esc(i.id)}">Dela</button>` : ""}
        <button type="button" class="lag-btn" data-revoke="${esc(i.id)}" data-k="revoke-${esc(i.id)}">Spärra</button>
      </div>` : ""}
    </li>`;

  swap(el, `
    <h2>Bjud in tittare</h2>
    <p>Samma länk fungerar för hela laget. Den som öppnar den på telefonen kan titta i SportAlong utan konto.</p>
    ${why ? `<p class="lag-note">${esc(why.text)}</p>` : ""}
    ${why?.stop ? "" : `
    <p class="lag-warn">${WARNING}</p>
    <form>
      <fieldset class="lag-choices">
        <legend>Hur länge ska inbjudan gälla?</legend>
        <label class="lag-choice"><input type="radio" name="end" value="season" checked><span><strong>Till slutet av säsongen</strong><small>Till och med ${esc(dayText(p.season))}</small></span></label>
        <label class="lag-choice"><input type="radio" name="end" value="month"><span><strong>En månad</strong><small>Till och med ${esc(dayText(p.month))}</small></span></label>
        <label class="lag-choice"><input type="radio" name="end" value="own"><span><strong>Eget datum</strong><small>Högst ett år framåt</small></span></label>
      </fieldset>
      <label class="lag-field hidden" id="lagEndField">Sista dag
        <input type="date" id="lagEnd" min="${p.min}" max="${p.max}">
      </label>
      <button class="lag-btn lag-btn-main" data-k="invite-create">Skapa inbjudan</button>
    </form>`}
    ${active.length ? `<h3>Inbjudningar som gäller</h3><ul class="lag-list">${active.map(row).join("")}</ul>` : ""}
    ${ended.length ? `<details class="lag-more"><summary>Tidigare inbjudningar (${ended.length})</summary><ul class="lag-list">${ended.map(row).join("")}</ul></details>` : ""}`);

  const form = el.querySelector("form");
  if (form) {
    const field = form.querySelector("#lagEndField");
    const input = form.querySelector("#lagEnd");
    const chosen = () => form.querySelector("input[name=end]:checked").value;
    form.addEventListener("change", () => {
      field.classList.toggle("hidden", chosen() !== "own");
      input.required = chosen() === "own";
    });
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const day = chosen() === "own" ? input.value : p[chosen()];
      if (!day) return;
      run(form.querySelector("button"), async () => {
        const made = await call("POST", `/teams/${enc(t.id)}/invitations`, { expiresAt: endOfDay(day) });
        count(t, 1);
        // First the list, or the dialog would give the focus back to a button that is gone.
        await renderInvites(el, t, reload);
        if (made?.link) shareDialog(made);
        else say("Inbjudan är skapad.");
      });
    });
  }
  el.querySelectorAll("[data-share]").forEach((b) => b.addEventListener("click", () => shareDialog(list.find((i) => i.id === b.dataset.share))));
  el.querySelectorAll("[data-revoke]").forEach((b) => b.addEventListener("click", async () => {
    const i = list.find((x) => x.id === b.dataset.revoke);
    if (!(await confirmDialog({
      title: "Spärra inbjudan?",
      html: `<p>Alla som har fått just den här länken förlorar åtkomsten direkt, även den som tittar nu. Andra inbjudningar påverkas inte.</p>
        <p>Det går inte att ångra. Den som fortfarande ska titta behöver en ny inbjudan.</p>
        <p class="lag-muted">Skapad ${esc(moment(i.createdAt))}, gäller till ${esc(until(i.expiresAt))}.</p>`,
      action: "Spärra",
      danger: true,
    }))) return;
    await run(b, async () => {
      await call("DELETE", `/teams/${enc(t.id)}/invitations/${enc(i.id)}`);
      count(t, -1);
      await renderInvites(el, t, reload);
      say("Inbjudan är spärrad.");
    });
  }));
}

/** The administrator is stored as "admin", a leader by name. */
export function who(by) {
  const name = typeof by === "object" ? by?.name : by;
  return !name || name === "admin" ? "administratören" : name;
}

const dayText = (day) => new Date(`${day}T12:00:00`).toLocaleDateString("sv-SE", { day: "numeric", month: "long", year: "numeric" });

/**
 * The suggested message. It names neither the team, the club nor a match: a
 * chat shows it in previews and on lock screens.
 */
export function shareText(invite) {
  return `Du är inbjuden att titta live i appen SportAlong.\n\nÖppna länken på telefonen:\n${invite.link}\n\nDen gäller till ${until(invite.expiresAt)}. Alla som har länken kan titta, så skicka den bara till dem som ska se lagets matcher.`;
}

async function shareDialog(invite) {
  const text = shareText(invite);
  const svg = await qrSvg(invite.link);
  await openDialog({
    title: "Dela inbjudan",
    html: `
      <p class="lag-warn">${WARNING}</p>
      <p class="lag-muted">Gäller till ${esc(until(invite.expiresAt))}. Texten nämner inte laget, så att inget syns i en förhandsvisning.</p>
      <pre class="lag-message">${esc(text)}</pre>
      <div class="lag-share">
        ${navigator.share ? '<button type="button" class="lag-btn lag-btn-main" data-do="share">Dela…</button>' : ""}
        <button type="button" class="lag-btn${navigator.share ? "" : " lag-btn-main"}" data-do="text">Kopiera texten</button>
        <button type="button" class="lag-btn" data-do="link">Kopiera länken</button>
      </div>
      <h3>QR-kod</h3>
      <p class="lag-muted">Visa koden på skärmen eller skriv ut den. Sätt inte upp den där vem som helst kan skanna den.</p>
      <div class="lag-qr" role="img" aria-label="QR-kod med inbjudan">${svg}</div>
      <div class="lag-actions"><button type="button" class="lag-btn" data-do="print">Skriv ut QR-koden</button></div>`,
    ready: (d) => {
      const on = (name, fn) => d.querySelector(`[data-do="${name}"]`)?.addEventListener("click", fn);
      on("share", async () => {
        try {
          await navigator.share({ text });
        } catch (err) {
          if (err.name !== "AbortError") say("Det gick inte att öppna delningen. Kopiera texten i stället.", true);
        }
      });
      on("text", async () => copied(await copyText(text), "Texten är kopierad."));
      on("link", async () => copied(await copyText(invite.link), "Länken är kopierad."));
      on("print", () => printQr(svg, invite));
    },
  });
}

const copied = (ok, text) => say(ok ? text : "Det gick inte att kopiera. Markera texten och kopiera den själv.", !ok);

/** Only the sheet is printed (lag.css): the code, what to do and how long it lasts. */
function printQr(svg, invite) {
  document.getElementById("lagPrint")?.remove();
  const sheet = document.createElement("div");
  sheet.id = "lagPrint";
  sheet.innerHTML = `<h1>Titta live i SportAlong</h1><div>${svg}</div><p>Skanna koden med telefonens kamera.</p><p>Gäller till ${esc(until(invite.expiresAt))}. Dela inte koden vidare.</p>`;
  document.body.append(sheet);
  const title = document.title;
  document.title = "Inbjudan SportAlong";
  const done = () => { sheet.remove(); document.title = title; };
  window.addEventListener("afterprint", done, { once: true });
  window.print();
}
