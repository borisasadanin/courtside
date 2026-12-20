// Run from web/ after building. The gallery uses the shipped modules with
// fictional data and logos from the OGraf examples. No network is needed.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium, webkit } from "playwright";
import { THEMES, GRAPHIC_VERSION } from "../modules/graphic-catalog.js";

const folder = "graphics/scoreboard/" + GRAPHIC_VERSION;
const manifest = JSON.parse(await readFile("dist/" + folder + "/scoreboard.ograf.json"));
assert.deepEqual(manifest.schema.properties.theme.enum, THEMES.map(t => t.id));
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1008, height: 600 } });
    await page.route("**/*", route => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/") return route.fulfill({ contentType: "text/html", body: `<!doctype html>
        <meta charset="utf-8"><style>
          body { margin:0; background:#101720; color:#f5f7fa; padding:24px; font:600 17px system-ui;
            display:grid; grid-template-columns:1fr 1fr; gap:22px 20px }
          h2 { margin:0 0 9px; font:inherit; letter-spacing:.01em }
          section { position:relative; aspect-ratio:16/9; border-radius:8px; overflow:hidden;
            background:radial-gradient(circle closest-side, transparent 35%,#fff4 36% 37%,transparent 38%),
            linear-gradient(90deg,transparent 49.75%,#fff4 49.75% 50.25%,transparent 50.25%),
            repeating-linear-gradient(0deg,#0001 0 1px,transparent 1px 12px),
            linear-gradient(125deg,#775439,#b2855e 65%,#805838) }
        </style>` });
      const prefix = path.startsWith("/examples/") ? "" : "dist/";
      return route.fulfill({ path: prefix + folder + path });
    });
    await page.goto("https://courtside.test/");
    await page.evaluate(async themes => {
      customElements.define("test-board", (await import("/scoreboard.js")).default);
      for (const { id, name } of themes) {
        const data = await (await fetch("/examples/" + id + ".json")).json();
        const item = document.createElement("article");
        const title = document.createElement("h2");
        title.textContent = name;
        const stage = document.createElement("section");
        const el = document.createElement("test-board");
        document.body.append(item);
        item.append(title, stage);
        stage.append(el);
        await el.load({ data: { ...data, theme: id, large: true } });
        await el.playAction({ goto: 0 });
        await Promise.all([...el.shadowRoot.querySelectorAll("img[src]")].map(img => img.decode()));
      }
    }, THEMES);
    if (engine === chromium && process.argv.includes("--refresh-gallery")) {
      await page.screenshot({ path: "../docs/ograf-teman.png", fullPage: true });
    }
    // Include long names, with and without team badges, in the smallest preview.
    for (const width of [320, 1280]) {
      for (const large of [true, false]) {
        const failures = await page.evaluate(async ({ width, large }) => {
          const errors = [];
          for (const [i, el] of [...document.querySelectorAll("test-board")].entries()) {
            const stage = el.parentElement;
            stage.style.width = width + "px";
            const name = "Stockholms Basketklubb Östra Skärgården Flickor U16 Lag Blå";
            await el.updateAction({ data: { large, own: { name, ...(i % 2 && { logoUrl: null }) },
              opponent: { name, ...(i % 2 && { logoUrl: null }) } } });
            const root = el.shadowRoot;
            const stageBox = stage.getBoundingClientRect();
            for (const item of root.querySelectorAll(".team-name, .score, .sponsor:not([hidden]), .board")) {
              const rect = item.getBoundingClientRect();
              if (rect.top < stageBox.top - 1 || rect.bottom > stageBox.bottom + 1 ||
                  rect.left < stageBox.left - 1 || rect.right > stageBox.right + 1 ||
                  (large && item.matches(".team-name") && (item.textContent !== name || item.scrollWidth > item.clientWidth + 1))) {
                errors.push([stage.previousSibling.textContent, item.className, rect.bottom - stageBox.bottom]);
              }
            }
          }
          return errors;
        }, { width, large });
        assert.deepEqual(failures, [], engine.name() + " " + width + " large=" + large + " " + JSON.stringify(failures));
      }
    }
    console.log(engine.name(), THEMES.length, "themes OK");
  } finally {
    await browser.close();
  }
}
