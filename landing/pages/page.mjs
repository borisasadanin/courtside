// The landing page, laid out once for every language. Text comes from
// strings.mjs; ids and data attributes are what site.js and films.js look for.
import { readFileSync } from "node:fs";

const here = (f) => new URL(f, import.meta.url);
const themeScript = readFileSync(here("theme.js"), "utf8");
const filmsSrc = readFileSync(here("films.html"), "utf8");

const SITE = "https://courtside.apps.osaas.io";
const START = (t) => `/auth/signin?returnTo=${encodeURIComponent(t.path + "?start=1")}`;

/** What search engines read about the page: the product, the site and the FAQ. */
function structuredData(t) {
  const text = (h) => h.replace(/<[^>]+>/g, "");
  const url = SITE + t.path;
  const data = {
    "@context": "https://schema.org",
    "@graph": [
      { "@type": "WebSite", "@id": `${url}#website`, url, name: "Courtside", inLanguage: t.lang },
      {
        "@type": "SoftwareApplication", name: "Courtside", url, description: t.description,
        image: `${SITE}${t.image}`, inLanguage: t.lang,
        applicationCategory: "MultimediaApplication", operatingSystem: "iOS, Web",
        isAccessibleForFree: true, license: "https://www.apache.org/licenses/LICENSE-2.0",
        offers: { "@type": "Offer", price: "0", priceCurrency: "EUR" },
      },
      {
        "@type": "FAQPage", "@id": `${url}#faq`, inLanguage: t.lang,
        mainEntity: t.faq.items.map(([q, a]) => ({
          "@type": "Question", name: text(q), acceptedAnswer: { "@type": "Answer", text: text(a) },
        })),
      },
    ],
  };
  return JSON.stringify(data).replace(/</g, "\\u003c");
}

/** One of the films in films.html, with its {{key.path}} text filled in. */
function film(name, t) {
  const m = filmsSrc.match(new RegExp(`<!--${name}-->([\\s\\S]*?)<!--/${name}-->`));
  return m[1].replace(/\{\{([\w.]+)\}\}/g, (_, k) => k.split(".").reduce((o, p) => o[p], t));
}

const featureIcons = [
  '<path d="M4 7h16v4H4zM5 11v10h14V11M12 7v14M12 7C2 7 7-3 12 7M12 7C22 7 17-3 12 7"/>',
  '<circle cx="12" cy="12" r="2"/><path d="M8 7a6 6 0 0 0 0 10M16 7a6 6 0 0 1 0 10M5 4a10 10 0 0 0 0 16M19 4a10 10 0 0 1 0 16"/>',
  '<rect x="2" y="4" width="20" height="16" rx="3"/><path d="m10 9 5 3-5 3Z"/>',
  '<path d="M12 2 4 5v6q0 7 8 11 8-4 8-11V5ZM8.5 11.5l2.5 2.5 5-5"/>',
  '<rect x="5" y="2" width="14" height="20" rx="3"/><path d="M10 5h4m-3 14h2"/>',
  '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
];

export function page(t) {
  const storyLink = `<a class="story-link" href="${t.story.path}">${t.story.label}</a>`;
  const start = START(t);
  const p = t.price;
  const plan = (key, featured, id) => {
    const c = p.plans[key];
    return `
        <article class="plan-card${featured ? " featured" : ""}" id="card-${id}">
          <span class="plan-flag" id="flag-${id}">${c.flag}</span>
          <h3>${c.name}</h3>
          <p class="plan-price"><b>${c.price}</b> ${c.per} <small>${c.vat}</small></p>
          <p class="for">${c.for}</p>
          <dl class="plan-rows">${c.rows.map(([k, v]) => `<div><dt>${k}</dt><dd${v === "–" ? ' class="no"' : ""}>${v}</dd></div>`).join("")}</dl>
          <button type="button" class="btn ${featured ? "btn-primary" : "btn-secondary"} btn-block" data-plan="${id === "personal" ? "PERSONAL" : "PROFESSIONAL"}">${c.cta}</button>
        </article>`;
  };

  return `<!DOCTYPE html>
<html lang="${t.lang}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${t.title}</title>
  <meta name="description" content="${t.description}">
  <meta name="theme-color" content="#0c1422">
  <script>${themeScript}</script>
  <link rel="canonical" href="${SITE}${t.path}">
  <link rel="alternate" hreflang="sv" href="${SITE}/sv/">
  <link rel="alternate" hreflang="en" href="${SITE}/">
  <link rel="alternate" hreflang="x-default" href="${SITE}/">
  <meta property="og:site_name" content="Courtside">
  <meta property="og:title" content="${t.title}">
  <meta property="og:description" content="${t.description}">
  <meta property="og:type" content="website">
  <meta property="og:url" content="${SITE}${t.path}">
  <meta property="og:locale" content="${t.locale}">
  <meta property="og:locale:alternate" content="${t.lang === "en" ? "sv_SE" : "en_GB"}">
  <meta property="og:image" content="${SITE}${t.image}">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta property="og:image:alt" content="${t.imageAlt}">
  <meta name="twitter:card" content="summary_large_image">
  <link rel="icon" href="/courtside.png" type="image/png">
  <link rel="apple-touch-icon" href="/apple-touch-icon.png">
  <link rel="preload" href="/fonts/inter-latin-wght-normal.woff2" as="font" type="font/woff2" crossorigin>
  <script type="application/ld+json">${structuredData(t)}</script>
  <link rel="stylesheet" href="/fonts/inter.css">
  <link rel="stylesheet" href="/site.css">
  <link rel="stylesheet" href="/films.css">
</head>
<body>
<!-- Generated by landing/pages/build.mjs from page.mjs and strings.mjs. Edit those, not this file. -->

<header class="site-header">
  <div class="wrap header-inner">
    <a class="wordmark" href="#top" aria-label="${t.nav.top}">
      <img src="/courtside.png" alt="" width="26" height="26">
      Courtside
    </a>
    <nav class="site-nav" aria-label="${t.nav.menu}">
      <a href="#funktioner">${t.nav.how}</a>
      <a href="#jamfor">${t.nav.features}</a>
      <a href="#pris">${t.nav.price}</a>
      <a href="#faq">${t.nav.faq}</a>
      <a class="about" href="${t.story.path}">${t.nav.about}</a>
      <a href="#kontakt">${t.nav.contact}</a>
    </nav>
    <div class="header-actions">
      <button type="button" id="theme-switch" hidden>
        <span class="to-light">
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/></svg>
          <span>${t.theme.light}</span>
        </span>
        <span class="to-dark">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.9 13.4A9 9 0 0 1 10.6 3.1a9 9 0 1 0 10.3 10.3Z"/></svg>
          <span>${t.theme.dark}</span>
        </span>
      </button>
      <a class="lang-switch" href="${t.other.path}" hreflang="${t.other.code.toLowerCase()}" lang="${t.other.code.toLowerCase()}" aria-label="${t.nav.lang}" title="${t.other.label}"><span aria-hidden="true">${t.other.flag}</span> ${t.other.code}</a>
      <a class="btn btn-primary btn-sm" href="#sa-funkar-det" data-start id="header-cta">${t.nav.start}</a>
    </div>
  </div>
</header>

<main id="top">

  <!-- INSTALLER: shown when signed in -->
  <section class="installer" id="installera" aria-labelledby="inst-h2" hidden>
    <div class="wrap">
      <div class="inst-panel">
        <div class="inst-top">
          <h2 id="inst-h2">${t.inst.h}</h2>
          <div class="inst-account">
            <span id="acc-plan"></span>
            <span id="acc-tokens"></span>
            <button type="button" id="signout">${t.inst.signout}</button>
          </div>
        </div>
        <div class="inst-expired" id="inst-expired" role="alert" hidden>
          <p>${t.inst.expired}</p>
          <a class="btn btn-primary" id="inst-expired-signin" href="/auth/signin?returnTo=${encodeURIComponent(t.path + "?start=1")}">${t.inst.expiredBtn}</a>
        </div>
        <div class="inst-grid">
          <div class="inst-box">
            <h3>${t.inst.listH}</h3>
            <p class="muted" id="inst-empty">${t.inst.empty}</p>
            <ul class="inst-list" id="inst-list"></ul>
          </div>
          <div class="inst-box">
            <div id="create-view">
              <h3>${t.inst.createH}</h3>
              <form id="create-form" novalidate>
                <div class="field">
                  <label for="f-display">${t.inst.display}</label>
                  <input type="text" id="f-display" maxlength="80" autocomplete="off" placeholder="${t.inst.displayPh}" required>
                </div>
                <div class="field">
                  <label for="f-club">${t.inst.club}</label>
                  <input type="text" id="f-club" maxlength="21" autocomplete="off" autocapitalize="off" spellcheck="false" required aria-describedby="f-club-hint">
                  <span class="hint" id="f-club-hint">${t.inst.clubHint}</span>
                  <span class="avail" id="f-club-avail" aria-live="polite"></span>
                </div>
                <p class="form-error" id="create-error" role="alert"></p>
                <button type="submit" class="btn btn-primary btn-block" id="create-btn">${t.inst.create}</button>
              </form>
              <p class="muted" style="margin-top:1rem">${t.inst.takes}</p>
              <p class="muted inst-dpa">${t.inst.dpa}</p>
              <p class="muted" id="inst-sportalong" hidden></p>
            </div>
            <div id="progress-view" hidden>
              <h3 id="progress-h">${t.inst.creating} <span id="progress-club"></span></h3>
              <ol class="steps" id="steps">
                ${["check", "storage", "token", "config", "app", "build", "online"].map((s, i) => `<li data-step="${s}">${t.inst.steps[i]}</li>`).join("\n                ")}
              </ol>
              <p class="progress-meta" id="progress-meta" aria-live="off"></p>
              <p class="progress-now" id="progress-now" aria-live="polite"></p>
              <div class="progress-calm" id="progress-calm">
                <p><b>${t.inst.calmH}</b> ${t.inst.calm}</p>
              </div>
              <div class="progress-fail" id="progress-fail" role="alert" hidden>
                <p class="progress-fail-h">${t.inst.failH}</p>
                <p id="progress-error"></p>
                <p id="progress-advice"></p>
                <p class="muted">${t.inst.cleaned}</p>
              </div>
              <div class="done-box" id="done-box" hidden>
                <p class="done-label">${t.inst.shareH}</p>
                <p class="done-share"><a id="done-url"></a> <button type="button" class="btn btn-secondary btn-sm" id="done-copy">${t.inst.copy}</button></p>
                <p class="done-warn" id="done-noown" hidden>${t.inst.noOwn}</p>
                <p class="muted">${t.inst.shareNote}</p>
                <p class="done-label" style="margin-top:1rem">${t.inst.codeNote}</p>
                <p class="code" id="done-code"></p>
                <p class="done-label" style="margin-top:1rem">${t.inst.nextH}</p>
                <ul class="done-codes">
                  <li><b>${t.inst.adminCode}</b> ${t.inst.adminCodeNote}</li>
                  <li><b>${t.inst.viewerCode}</b> ${t.inst.viewerCodeNote}</li>
                </ul>
                <a class="btn btn-primary btn-block" id="done-open">${t.inst.openPins}</a>
              </div>
              <button type="button" class="btn btn-secondary btn-block" id="progress-back" hidden style="margin-top:1rem">${t.inst.back}</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  </section>

  <!-- GUEST WELCOME: only visible at #gast, where a shared guest clip from another club links -->
  <aside class="guest-welcome" id="gast" aria-labelledby="gast-h2">
    <div class="wrap guest-welcome-inner">
      <h2 id="gast-h2">${t.guest.h}</h2>
      <p>${t.guest.p}</p>
      <div class="actions">
        <a class="btn btn-primary" href="${start}" data-start>${t.guest.cta}</a>
        <a class="btn btn-secondary" href="#sa-funkar-det">${t.guest.cta2}</a>
      </div>
    </div>
  </aside>

  <section class="hero" aria-labelledby="hero-h1">
    <img src="/basket/finish.webp" fetchpriority="high" alt="">
    <div class="wrap">
      <span class="eyebrow">${t.hero.eyebrow}</span>
      <h1 id="hero-h1">${t.hero.h1}</h1>
      <p>${t.hero.lead}</p>
      <p class="gift">${t.hero.gift} ${storyLink}</p>
      <div class="actions">
        <a class="btn btn-primary" href="#sa-funkar-det" data-start><span>${t.hero.cta}</span><span aria-hidden="true">→</span></a>
        <a class="demo" href="#funktioner"><span aria-hidden="true">▶</span> ${t.hero.demo}</a>
      </div>
    </div>
  </section>

  <aside class="journal" aria-labelledby="journal-title">
    <div class="wrap journal-inner">
      <img src="/historien/TAoSS.png" width="2956" height="1503" alt="The Art of Sideline Streaming">
      <div class="journal-copy">
        <h2 id="journal-title">${t.journal.title}</h2>
        <p>${t.journal.intro}</p>
      </div>
      <div class="journal-links">
        <a class="journal-read" href="https://www.linkedin.com/newsletters/the-art-of-sideline-streaming-7538839337434509312/">${t.journal.read}<span aria-hidden="true">↗</span></a>
        <a class="journal-story" href="${t.story.path}">${t.journal.origin}<span aria-hidden="true">→</span></a>
      </div>
    </div>
  </aside>

  <section id="funktioner" aria-labelledby="demo-h2">
    <div class="wrap">
      <div class="showcase">
        <div>
          <span class="eyebrow">${t.who.eyebrow}</span>
          <h2 id="demo-h2">${t.hero.demo}</h2>
          <p class="intro">${t.who.intro}</p>
          <div class="film-choice" role="radiogroup" aria-labelledby="demo-h2">
            ${t.who.films.map((label, i) => `<label>
              <input type="radio" name="demo" value="${i}"${i === 0 ? " checked" : ""}>
              <span>${label}</span>
            </label>`).join("")}
          </div>
        </div>
        <div class="film-view">
          ${["film-live", "film-clip", "film-setup"].map(name => film(name, t).trim()).join("\n")}
        </div>
      </div>
      <div class="columns features">
        ${t.who.features.map(([title, text], i) => `<article class="card">
          <svg width="28" height="28" viewBox="0 0 24 24" aria-hidden="true">${featureIcons[i]}</svg>
          <h3>${title}</h3>
          <p>${text}</p>
        </article>`).join("")}
      </div>
      <p class="journey">${t.who.journey}</p>
    </div>
  </section>

  <section id="for-vem" aria-labelledby="who-h2">
    <div class="wrap">
      <h2 id="who-h2">${t.who.h2}</h2>
      <div class="columns audience">
        ${t.who.cards.map(([title, text]) => `<div><h3>${title}</h3><p>${text}</p></div>`).join("")}
      </div>
    </div>
  </section>

  <section id="agarskap" aria-labelledby="own-h2">
    <div class="wrap split">
      <div>
        <span class="eyebrow">${t.own.eyebrow}</span>
        <h2 id="own-h2">${t.own.h2}</h2>
        <p>${t.own.lead}</p>
      </div>
      <div>
        <p>${t.own.text}</p>
        <p class="aside">${t.own.note}</p>
        <details><summary>${t.own.more}</summary><p>${t.own.gdpr}</p></details>
      </div>
    </div>
  </section>

  <section class="compare" id="jamfor" aria-labelledby="compare-h2">
    <div class="wrap">
      <h2 id="compare-h2">${t.cmp.h2}</h2>
      <p class="intro">${t.cmp.sub}</p>
      <table>
        <thead><tr>${t.cmp.head.map(h => `<th scope="col">${h}</th>`).join("")}</tr></thead>
        <tbody>${t.cmp.rows.map(([label, ...cells]) => `
          <tr><th scope="row">${label}</th>${cells.map((cell,i) => `<td data-label="${t.cmp.head[i+1]}">${cell}</td>`).join("")}</tr>`).join("")}
        </tbody>
      </table>
      <a class="cost" href="#pris">${t.hero.price} ↓</a>
    </div>
  </section>

  <section id="pris" aria-labelledby="price-h2">
    <div class="wrap">
      <span class="eyebrow">${p.eyebrow}</span>
      <h2 id="price-h2">${p.h2}</h2>
      <p class="intro">${p.sub}</p>
      <div id="pris-ingar" class="columns">
        ${p.explain.map(([big, label, body]) => `<article class="card">
          <h3><span>${big}</span>${label}</h3><p>${body}</p>
        </article>`).join("")}
      </div>
      <details id="pris-planer">
        <summary>${p.plansH}</summary>
        <p>${p.plansP}</p>
        <div class="plans">${plan("personal", true, "personal")}${plan("pro", false, "professional")}</div>
      <p class="calc-explain" id="pris-raknare">${p.calcExplain}</p>
      <div class="calc" aria-labelledby="calc-h3">
        <div>
          <h3 id="calc-h3">${p.calc.h}</h3>
          <p class="subline">${p.calc.hint}</p>
          <div class="field">
            <div class="presets" role="group" aria-label="${p.calc.presetsLabel}">
              <button type="button" class="preset" data-m="2" data-h="2">${p.calc.presets[0]}</button>
              <button type="button" class="preset" data-m="5" data-h="2">${p.calc.presets[1]}</button>
              <button type="button" class="preset" data-m="20" data-h="2">${p.calc.presets[2]}</button>
            </div>
          </div>
          <div class="field">
            <div class="field-top"><label for="matches">${p.calc.matches}</label><output id="matches-out" for="matches">2</output></div>
            <input type="range" id="matches" min="1" max="40" step="1" value="2">
            <div class="hint">${p.calc.matchesHint}</div>
          </div>
          <div class="field">
            <div class="field-top"><label for="hours">${p.calc.hours}</label><output id="hours-out" for="hours">2 h</output></div>
            <input type="range" id="hours" min="1" max="4" step="0.5" value="2">
            <div class="hint">${p.calc.hoursHint}</div>
          </div>
        </div>
        <div class="result" aria-live="polite">
          <div class="result-big">${p.calc.lead}<strong><span id="tok-month">1 060</span> ${p.calc.unit}</strong></div>
          <div class="bar" aria-hidden="true"><span class="base" id="bar-base"></span><span class="live" id="bar-live"></span></div>
          <div class="legend">
            <span><i style="background:#6b7280"></i>${p.calc.base} <b id="tok-base">930</b></span>
            <span><i style="background:var(--accent)"></i>${p.calc.live} <b id="tok-live">130</b></span>
            <span>${p.calc.ofPlan[0]} <b id="tok-plan">1 200</b> ${p.calc.ofPlan[1]}</span>
          </div>
          <div class="reco">
            <div class="k">${p.calc.reco}</div>
            <div class="plan" id="reco-plan">${p.calc.recoDefault}</div>
            <p id="reco-text"></p>
          </div>
        </div>
      </div>
        <p class="note">${p.note}</p>
      </details>
      <details id="pris-drift"><summary>${p.host}</summary><p>${p.self}</p></details>
      <details><summary>${p.stop}</summary><p>${p.cancel}</p></details>
    </div>
  </section>

  <section id="sa-funkar-det" aria-labelledby="how-h2">
    <div class="wrap">
      <span class="eyebrow">${t.how.eyebrow}</span>
      <h2 id="how-h2">${t.how.h2}</h2>
      <ol class="columns">
        ${t.how.steps.map(([h, b]) => `<li><h3>${h}</h3><p>${b}</p></li>`).join("")}
      </ol>
      <div class="actions">
        <a class="btn btn-primary" href="https://cloud.liivo.ai/sign-in" id="liivo-signup">${t.how.cta} ↗</a>
        <a class="btn btn-secondary" href="${start}" data-start>${t.how.login}</a>
      </div>
      <p class="aside">${t.how.small}</p>
    </div>
  </section>

  <!-- FAQ -->
  <section id="faq" aria-labelledby="faq-h2">
    <div class="wrap faq-wrap">
      <div class="section-head"><h2 id="faq-h2">${t.faq.h2}</h2></div>
      <div class="faq">
        ${t.faq.items.map(([q, a]) => `<details>
          <summary>${q}</summary>
          <p>${a}</p>
        </details>`).join("\n        ")}
      </div>
    </div>
  </section>

  <details id="kontakt" class="wrap">
    <summary>${t.contact.h2}</summary>
    <p>${t.contact.sub}</p>
      <form class="contact card" id="contact-form" novalidate>
        <div class="contact-row">
          <div class="field"><label for="c-name">${t.contact.name}</label><input type="text" id="c-name" name="name" autocomplete="name" maxlength="100" required></div>
          <div class="field"><label for="c-email">${t.contact.email}</label><input type="email" id="c-email" name="email" autocomplete="email" maxlength="200" required></div>
        </div>
        <div class="field"><label for="c-club">${t.contact.club} <span class="hint">(${t.contact.optional})</span></label><input type="text" id="c-club" name="club" autocomplete="organization" maxlength="120"></div>
        <div class="field"><label for="c-message">${t.contact.message}</label><textarea id="c-message" name="message" rows="5" maxlength="5000" required></textarea></div>
        <div class="hp" aria-hidden="true"><label for="c-website">${t.contact.hp}</label><input type="text" id="c-website" name="website" tabindex="-1" autocomplete="off"></div>
        <p class="form-error" id="contact-error" role="alert"></p>
        <div class="contact-actions">
          <button type="submit" class="btn btn-primary" id="contact-send">${t.contact.send}</button>
          <p class="muted">${t.contact.privacy}</p>
        </div>
      </form>
      <div class="contact card contact-done" id="contact-done" role="status" tabindex="-1" hidden>
        <h3>${t.contact.doneH}</h3>
        <p>${t.contact.doneP}</p>
      </div>
  </details>

  <!-- CTA -->
  <section class="cta-band" id="kom-igang" aria-labelledby="cta-h2">
    <div class="wrap">
      <h2 id="cta-h2">${t.end.h2}</h2>
      <p>${t.end.sub}</p>
      <p class="auth-notice" id="auth-notice" role="alert" hidden></p>
      <div class="actions">
        <a class="btn btn-primary" href="#sa-funkar-det" data-start>${t.end.cta}</a>
        <a class="btn btn-secondary" href="#kontakt">${t.end.cta2}</a>
      </div>

    </div>
  </section>
</main>

<footer>
  <div class="wrap">
    <p>${t.foot.runs} <a href="https://www.liivo.ai/" rel="noopener">Liivo Cloud</a> · ${t.foot.oss}</p>
    <p>${storyLink} · ${t.foot.links.map(([h, l]) => `<a href="${h}">${l}</a>`).join(" · ")} · <a href="${t.other.path}" hreflang="${t.other.code.toLowerCase()}">${t.other.flag} ${t.other.label}</a></p>
  </div>
</footer>

<script src="/site.js"></script>
<script src="/films.js"></script>
</body>
</html>
`;
}
