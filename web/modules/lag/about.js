// === /lag: about the team. Every field is optional ===

import { call, enc, esc, run, say, team } from "./core.js";

export function renderAbout(el, { reload }) {
  const t = team();
  const a = t.about || {};
  const d = a.description || {};
  el.innerHTML = `
    <section class="lag-card">
      <h2>Om laget</h2>
      <p>Allt här är frivilligt och visas i SportAlong för dem som har lagets inbjudan. Tomma fält syns inte.</p>
      <form>
        <label class="lag-field">Lagbeteckning<input type="text" id="abDetail" maxlength="40" placeholder="Till exempel Damer eller P14" value="${esc(a.detail)}"></label>
        <label class="lag-field">Beskrivning på svenska<textarea id="abSv" maxlength="600" rows="4">${esc(d.sv)}</textarea></label>
        <label class="lag-field">Beskrivning på engelska<textarea id="abEn" maxlength="600" rows="4" lang="en">${esc(d.en)}</textarea></label>
        <label class="lag-field">Hemmaarena<input type="text" id="abVenue" maxlength="80" value="${esc(a.venue)}"></label>
        <label class="lag-field">Webbplats<input type="text" id="abWebsite" maxlength="200" inputmode="url" autocapitalize="none" placeholder="https://" value="${esc(a.website)}"></label>
        <label class="lag-field">Kontakt för tittare<input type="text" id="abContact" maxlength="120" autocapitalize="none" aria-describedby="abContactNote" value="${esc(a.contact)}"></label>
        <p class="lag-muted" id="abContactNote">Alla med en inbjudan ser kontakten. Ange hellre lagets mejladress än ett privat nummer.</p>
        <button class="lag-btn lag-btn-main">Spara</button>
      </form>
    </section>`;
  const val = (id) => el.querySelector(`#${id}`).value.trim();
  el.querySelector("form").addEventListener("submit", (e) => {
    e.preventDefault();
    let website = val("abWebsite");
    if (website && !/^[a-z]+:\/\//i.test(website)) website = `https://${website}`;
    if (website && !/^https?:\/\/[^\s/]+\.[^\s]+$/i.test(website)) {
      say("Webbplatsen ser inte ut som en adress. Skriv till exempel https://klubben.se", true);
      el.querySelector("#abWebsite").focus();
      return;
    }
    el.querySelector("#abWebsite").value = website;
    run(el.querySelector("form button"), async () => {
      await call("PUT", `/teams/${enc(t.id)}/about`, {
        description: { sv: val("abSv"), en: val("abEn") },
        contact: val("abContact"),
        venue: val("abVenue"),
        website,
        detail: val("abDetail"),
      });
      await reload({ keepPanel: true });
      say("Sparat.");
    });
  });
}
