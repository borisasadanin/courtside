// === A sponsor's offer and page, in Hantera > Sponsring (#214, #215, #230) ===
//
// Drawn under the sponsor's form when its card is open (sponsor-cards.js):
//
//   - the offer: text, code, link, when it can be fetched, the end time, how
//     it is redeemed, and switching it off (#214)
//   - the add-on for a package without offers: once (500 kr) or a month
//     (1 000 kr). Courtside takes no payment: the club invoices (#215)
//   - the sponsor page: about, address, opening hours, contact, pictures and
//     which of the sponsor's clips it shows (#230)
//
// `ctx` is the cards' context: ctx.data, ctx.send(), ctx.redraw(), ctx.reload().

import { escapeHtml, mediaUrl } from "./utils.js";
import { resizePhoto } from "./branding.js";

const esc = escapeHtml;

const FETCH_LABELS = {
  match: "Under matchen",
  matchday: "Matchdagen",
  ongoing: "Tills vidare",
};
const FETCH_HELP = {
  match: "I livesändningen, från start till slutsignalen.",
  matchday: "I livesändningen och i repriser samma dag.",
  ongoing: "I sändningar, repriser och på sponsorsidan, tills du stänger av det.",
};

function replace(ctx, sponsor) {
  const i = ctx.data.sponsors.findIndex((x) => x.id === sponsor.id);
  if (i !== -1) ctx.data.sponsors[i] = { ...ctx.data.sponsors[i], ...sponsor };
}

/** "2026-12-24T23:00" in the browser's time, for <input type="datetime-local">. */
function localInput(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function today() {
  return localInput(new Date().toISOString()).slice(0, 10);
}

/** Today at 23:00, or tomorrow when that has passed: a sensible first end time. */
function defaultEnd() {
  const d = new Date();
  d.setHours(23, 0, 0, 0);
  if (d <= new Date()) d.setDate(d.getDate() + 1);
  return localInput(d.toISOString());
}

function when(iso) {
  return new Date(iso).toLocaleString("sv-SE", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

/** Everything under an open sponsor card. */
export function offerAndPagePanels(sponsor, ctx) {
  const wrap = document.createElement("div");
  wrap.className = "sponsor-extra";
  wrap.append(offerPanel(sponsor, ctx), pagePanel(sponsor, ctx));
  return wrap;
}

// --- The offer (#214) and the add-on (#215) ---

function offerPanel(sponsor, ctx) {
  const rules = sponsor.offerRules || { modes: [], source: "none" };
  const offer = sponsor.offer;
  const box = document.createElement("section");
  box.className = "admin-branding sponsor-offer";
  box.setAttribute("aria-label", `Erbjudande från ${sponsor.name}`);

  const addon = sponsor.offerAddon;
  const addonText = addon
    ? addon.kind === "month"
      ? `Månadstillägg (1 000 kr) till och med ${when(addon.until)}.`
      : addon.until
        ? `Engångstillägg (500 kr), används till ${when(addon.until)}.`
        : "Engångstillägg (500 kr), inte använt än."
    : "";
  const fromPackage = rules.source === "package";

  const state = !offer ? "Inget erbjudande."
    : !offer.active ? "Avstängt."
    : Date.parse(offer.endsAt) <= Date.now() ? `Gick ut ${when(offer.endsAt)}.`
    : `På, gäller till ${when(offer.endsAt)}.`;

  const modes = ["match", "matchday", "ongoing"];
  box.innerHTML = `
    <h3 class="sponsor-legend">Erbjudande till tittarna</h3>
    <p class="privacy-admin-intro">Tittarna hämtar en kupong med QR-koden på tv:n eller knappen i mobilen och visar den i butiken. ${esc(state)}</p>
    ${fromPackage ? "" : `
      <div class="sponsor-addon">
        <p class="privacy-admin-intro">${addonText ? esc(addonText) : esc(rules.reason || "Paketet har inga erbjudanden.")}</p>
        <div class="sponsor-addon-row">
          <label class="branding-field">Tillägg
            <select name="addonKind" class="sponsor-select">
              <option value="once"${addon?.kind === "once" ? " selected" : ""}>En gång – 500 kr</option>
              <option value="month"${addon?.kind === "month" ? " selected" : ""}>En månad – 1 000 kr</option>
            </select>
          </label>
          <label class="branding-field">Från
            <input type="date" name="addonFrom" value="${esc(addon?.from || today())}">
          </label>
        </div>
        <div class="branding-save-row">
          <button class="admin-pair-btn" type="button" data-action="addon">${addon ? "Byt tillägg" : "Lägg till tillägg"}</button>
          ${addon ? '<button class="branding-link" type="button" data-action="addon-remove">Ta bort tillägget</button>' : ""}
          <span class="branding-status" data-status="addon" role="status"></span>
        </div>
        <p class="privacy-admin-intro">Courtside tar inte betalt. Klubben fakturerar sponsorn själv.</p>
      </div>`}
    <form class="sponsor-offer-form"${rules.modes.length === 0 ? " hidden" : ""}>
      <label class="branding-field">Erbjudandet
        <input type="text" name="text" maxlength="120" autocomplete="off" placeholder="10 % på hela notan" value="${esc(offer?.text || "")}" required>
      </label>
      <label class="branding-field">Rabattkod (frivillig)
        <input type="text" name="code" maxlength="30" autocomplete="off" value="${esc(offer?.code || "")}">
      </label>
      <label class="branding-field">Länk till erbjudandet eller webbshoppen (frivillig)
        <input type="text" name="url" inputmode="url" autocomplete="off" placeholder="https://" value="${esc(offer?.url || "")}">
      </label>
      <fieldset class="sponsor-fieldset">
        <legend class="sponsor-legend">Kan hämtas</legend>
        ${modes.map((m) => {
          const allowed = rules.modes.includes(m);
          const checked = (offer?.fetch || rules.modes[0]) === m;
          return `<label class="team-own"><input type="radio" name="fetch" value="${m}"${checked ? " checked" : ""}${allowed ? "" : " disabled"}>
            <span>${FETCH_LABELS[m]} <span class="sponsor-off-note">${esc(allowed ? FETCH_HELP[m] : (rules.reason || "Ingår inte."))}</span></span></label>`;
        }).join("")}
      </fieldset>
      <label class="branding-field">Sluttid – visas stort på kupongen
        <input type="datetime-local" name="endsAt" value="${esc(localInput(offer && Date.parse(offer.endsAt) > Date.now() ? offer.endsAt : null) || defaultEnd())}" required>
      </label>
      <p class="privacy-admin-intro">Knappen och QR-koden försvinner en halvtimme före sluttiden. En ändrad sluttid gäller bara nya kuponger.</p>
      <fieldset class="sponsor-fieldset">
        <legend class="sponsor-legend">I butiken</legend>
        <label class="team-own"><input type="radio" name="redeem" value="staff"${offer?.redeem !== "show" ? " checked" : ""}> Personalen löser in kupongen (en gång)</label>
        <label class="team-own"><input type="radio" name="redeem" value="show"${offer?.redeem === "show" ? " checked" : ""}> Bara visa (till exempel en kod för webbshoppen)</label>
      </fieldset>
      <div class="branding-save-row">
        <button class="admin-pair-btn" type="submit">${offer?.active ? "Spara erbjudandet" : "Slå på erbjudandet"}</button>
        ${offer?.active ? '<button class="branding-link" type="button" data-action="off">Stäng av</button>' : ""}
        <span class="branding-status" data-status="offer" role="status"></span>
      </div>
    </form>`;

  const status = (which, text, isError = false) => {
    const el = box.querySelector(`[data-status="${which}"]`);
    if (!el) return;
    el.textContent = text;
    el.classList.toggle("error", isError);
  };
  const base = `/api/admin/sponsorship/sponsors/${encodeURIComponent(sponsor.id)}`;
  const after = (res, which, text) => {
    replace(ctx, res.sponsor);
    ctx.redraw();
    document.querySelector(`.sponsor-card[data-id="${sponsor.id}"] [data-status="${which}"]`)?.replaceChildren(text);
  };

  const form = box.querySelector("form");
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const endsLocal = form.elements.endsAt.value;
    const body = {
      text: form.elements.text.value,
      code: form.elements.code.value.trim(),
      url: form.elements.url.value.trim(),
      fetch: form.querySelector('input[name="fetch"]:checked')?.value,
      endsAt: endsLocal ? new Date(endsLocal).toISOString() : "",
      redeem: form.querySelector('input[name="redeem"]:checked')?.value,
      active: true,
    };
    status("offer", "Sparar…");
    try {
      after(await ctx.send("PUT", `${base}/offer`, body), "offer", "Sparat.");
    } catch (err) {
      status("offer", err.message, true);
    }
  });
  box.querySelector('[data-action="off"]')?.addEventListener("click", async () => {
    status("offer", "Stänger av…");
    try {
      after(await ctx.send("DELETE", `${base}/offer`), "offer", "Avstängt. Hämtade kuponger gäller till sin sluttid.");
    } catch (err) {
      status("offer", err.message, true);
    }
  });
  box.querySelector('[data-action="addon"]')?.addEventListener("click", async () => {
    status("addon", "Sparar…");
    try {
      const body = { kind: box.querySelector('select[name="addonKind"]').value, from: box.querySelector('input[name="addonFrom"]').value };
      after(await ctx.send("PUT", `${base}/offer-addon`, body), "addon", "Tillägget är sparat.");
    } catch (err) {
      status("addon", err.message, true);
    }
  });
  box.querySelector('[data-action="addon-remove"]')?.addEventListener("click", async () => {
    status("addon", "Tar bort…");
    try {
      after(await ctx.send("DELETE", `${base}/offer-addon`), "addon", "Tillägget är borttaget.");
    } catch (err) {
      status("addon", err.message, true);
    }
  });
  return box;
}

// --- The sponsor page (#230) ---

function pagePanel(sponsor, ctx) {
  const page = sponsor.page || { images: [], clipIds: [] };
  const clips = ctx.data.clips.filter((c) => c.sponsorId === sponsor.id && c.status === "ready");
  const box = document.createElement("section");
  box.className = "admin-branding sponsor-page-admin";
  box.setAttribute("aria-label", `Sponsorsidan för ${sponsor.name}`);
  const pageUrl = `/sponsor/${encodeURIComponent(sponsor.id)}`;

  box.innerHTML = `
    <h3 class="sponsor-legend">Sponsorsidan</h3>
    <p class="privacy-admin-intro">Ingår i alla paket. Kupongen och sponsorns logga länkar hit, så kunden ser adress och öppettider.
      <a href="${pageUrl}" target="_blank" rel="noopener">Förhandsgranska sidan</a></p>
    <form class="sponsor-page-form">
      <label class="branding-field">Om företaget
        <textarea name="about" maxlength="1000" rows="4">${esc(page.about || "")}</textarea>
      </label>
      <label class="branding-field">Adress
        <input type="text" name="address" maxlength="200" autocomplete="off" value="${esc(page.address || "")}">
      </label>
      <label class="branding-field">Öppettider
        <textarea name="hours" maxlength="300" rows="3" placeholder="Mån–fre 10–20&#10;Lör 10–16">${esc(page.hours || "")}</textarea>
      </label>
      <label class="branding-field">Telefon
        <input type="tel" name="phone" maxlength="30" autocomplete="off" value="${esc(page.phone || "")}">
      </label>
      <label class="branding-field">Mejl
        <input type="email" name="email" maxlength="120" autocomplete="off" value="${esc(page.email || "")}">
      </label>
      <label class="branding-field">Webbplats (annars sponsorns länk)
        <input type="text" name="website" inputmode="url" autocomplete="off" placeholder="https://" value="${esc(page.website || "")}">
      </label>
      <fieldset class="sponsor-fieldset">
        <legend class="sponsor-legend">Klipp på sidan</legend>
        ${clips.length
          ? clips.map((c) => `<label class="team-own"><input type="checkbox" name="clip" value="${esc(c.id)}"${page.clipIds.includes(c.id) ? " checked" : ""}> ${esc(c.name)}</label>`).join("")
          : '<p class="privacy-admin-intro">Sponsorn har inga färdiga klipp.</p>'}
      </fieldset>
      <div class="branding-save-row">
        <button class="admin-pair-btn" type="submit">Spara sidan</button>
        <span class="branding-status" data-status="page" role="status"></span>
      </div>
    </form>
    <div class="sponsor-page-images">
      <div class="sponsor-legend">Bilder (högst 6), till exempel veckans rabattblad</div>
      <div class="sponsor-page-thumbs">
        ${page.images.map((img, i) => `
          <figure class="sponsor-page-thumb" data-image="${esc(img.id)}">
            <img src="${esc(mediaUrl(`/api/sponsor-pages/${sponsor.id}/images/${img.id}?v=${encodeURIComponent(img.updatedAt)}`))}" alt="">
            <figcaption>
              <button type="button" class="sponsor-step" data-move="-1" aria-label="Flytta bild ${i + 1} tidigare"${i === 0 ? " disabled" : ""}>←</button>
              <button type="button" class="sponsor-step" data-move="1" aria-label="Flytta bild ${i + 1} senare"${i === page.images.length - 1 ? " disabled" : ""}>→</button>
              <button type="button" class="branding-link" data-remove>Ta bort</button>
            </figcaption>
          </figure>`).join("")}
      </div>
      <div class="branding-save-row">
        <button type="button" class="admin-pair-btn branding-upload" data-action="add-image"${page.images.length >= 6 ? " disabled" : ""}>Lägg till bild</button>
        <input type="file" accept="image/png,image/jpeg,image/webp" class="visually-hidden-file" tabindex="-1" aria-hidden="true">
        <span class="branding-status" data-status="image" role="status">PNG, JPG eller WebP.</span>
      </div>
    </div>`;

  const status = (which, text, isError = false) => {
    const el = box.querySelector(`[data-status="${which}"]`);
    el.textContent = text;
    el.classList.toggle("error", isError);
  };
  const base = `/api/admin/sponsorship/sponsors/${encodeURIComponent(sponsor.id)}/page`;
  const after = (res, which, text) => {
    replace(ctx, res.sponsor);
    ctx.redraw();
    document.querySelector(`.sponsor-card[data-id="${sponsor.id}"] [data-status="${which}"]`)?.replaceChildren(text);
  };

  const form = box.querySelector("form");
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = form.elements;
    const body = {
      about: f.about.value,
      address: f.address.value,
      hours: f.hours.value,
      phone: f.phone.value,
      email: f.email.value,
      website: f.website.value.trim(),
      clipIds: [...form.querySelectorAll('input[name="clip"]:checked')].map((b) => b.value),
    };
    status("page", "Sparar…");
    try {
      after(await ctx.send("PATCH", base, body), "page", "Sparat.");
    } catch (err) {
      status("page", err.message, true);
    }
  });

  const input = box.querySelector('input[type="file"]');
  box.querySelector('[data-action="add-image"]').addEventListener("click", () => input.click());
  input.addEventListener("change", async () => {
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    const type = (file.type || "").toLowerCase();
    if (type && !["image/png", "image/jpeg", "image/webp"].includes(type)) return status("image", "Bilden ska vara PNG, JPG eller WebP.", true);
    if (file.size > 20 * 1024 * 1024) return status("image", "Bilden är för stor. Välj en bild på högst 20 MB.", true);
    status("image", "Laddar upp…");
    try {
      const dataUrl = await resizePhoto(file);
      after(await ctx.send("POST", `${base}/images`, { dataUrl }), "image", "Bilden är tillagd.");
    } catch (err) {
      status("image", err.message, true);
    }
  });

  for (const fig of box.querySelectorAll(".sponsor-page-thumb")) {
    const id = fig.dataset.image;
    fig.querySelector("[data-remove]").addEventListener("click", async () => {
      status("image", "Tar bort…");
      try {
        after(await ctx.send("DELETE", `${base}/images/${encodeURIComponent(id)}`), "image", "Bilden är borttagen.");
      } catch (err) {
        status("image", err.message, true);
      }
    });
    for (const btn of fig.querySelectorAll("[data-move]")) {
      btn.addEventListener("click", async () => {
        const ids = page.images.map((x) => x.id);
        const i = ids.indexOf(id);
        const j = i + Number(btn.dataset.move);
        if (j < 0 || j >= ids.length) return;
        [ids[i], ids[j]] = [ids[j], ids[i]];
        try {
          after(await ctx.send("PUT", `${base}/images/order`, { ids }), "image", "Ordningen är sparad.");
        } catch (err) {
          status("image", err.message, true);
        }
      });
    }
  }
  return box;
}
