// Run after npm run build. All HTTP requests are intercepted; no club, camera,
// network service or viewer credentials are required.
import { chromium, webkit } from "playwright";
import { THEMES } from "../modules/graphic-catalog.js";
import { build } from "esbuild";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";

const html = (await readFile("dist/index.html", "utf8")).replace(/<script[^>]*><\/script>/g, "");
const driver = (await build({
  stdin: {
    contents: `
      import { state, dom, initDom } from './modules/state.js';
      import { showScoreboard, hideScoreboard } from './modules/scoreboard.js';
      import { initPlayer } from './modules/player.js';
      import { showAdminPage } from './modules/admin.js';
      initDom();
      initPlayer({});
      Object.assign(window, { state, dom, showScoreboard, hideScoreboard, showAdminPage });
      dom.playerView.classList.remove('hidden');
      dom.overlay.classList.add("hidden");
      dom.wrapper.style.width = "320px";
      state.currentStreamUrl = '/film.m3u8';
      state.currentStatus = "live";
      Object.defineProperty(dom.video, 'currentTime', { writable:true, value:0 });
    `,
    resolveDir: process.cwd(),
  },
  bundle: true, format: "iife", target: "es2015", write: false,
})).outputFiles[0].text;

const own = { id: "A", own: true, name: "Havsvik Basket", shortName: "HAV", color: "#994411" };
const opponent = { id: "B", own: false, name: "Åsby Basket", shortName: "ÅSB", color: "#224488" };
const changes = [
  [0, "synced", true], [0, "own", 0], [0, "opponent", 8], [0, "period", 2],
  [0, "clock", [6100, -1, 100, 0]], [1, "own", 2], [1.1, "clock", [5990, -1, 10, 1.1]],
  [1.5, "clock", [5950, 0, 1, 1.5]], [2, "period", 3], [2.2, "synced", false],
];
const file = "p1_a0.ts";
const fixtures = { teams: { own: own.name, opponent: opponent.name },
  graphics: { theme: "christmas", version: "1" },
  recordings: { s1: [{ file, changes, last: 2.5 }] },
};
const selectors = "courtside-scoreboard-1";
const samples = [
  [0, "0", "P2", "1:01"], [0.99, "0", "P2", "1:01"], [1, "2", "P2", "1:00"],
  [1.25, "2", "P2", "59.7"], [1.6, "2", "P2", "59.5"], [2, "2", "P3", "59.5"], [2.4, "2", "P3", ""],
];

async function scenario(browser, mode) {
  const page = await browser.newPage({ viewport: { width: 854, height: 640 } });
  page.setDefaultTimeout(4500);
  const errors = [], events = [];
  let manifests = 0, streamCalls = 0, playlists = 0;
  const writes = [];
  const settings = { club: { theme: "standard", intervals: [] }, teams: {}, matches: {}, periodCard: false };
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/*", route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const json = data => route.fulfill({ json: data });
    if (path === "/match/pilot") return route.fulfill({ contentType: "text/html", body: html });
    if (path === "/api/teams") return json([own, opponent]);
    if (path.endsWith("/scoreboard")) {
      streamCalls++;
      if (mode === "cards") {
        // Existing viewers get a manual cue even after fetching the segment.
        const replay = path.includes("/vod/");
        return json({ ...fixtures, graphics: { ...fixtures.graphics, layout: "right", periodCard: replay },
          cards: !replay && streamCalls > 1 ? { s1: [file] } : {},
          recordings: streamCalls === 1 || replay ? { s1: [{ file, last: 12, changes: changes.slice(0, 4) }] } : {},
          next: "1.1" });
      }
      if (mode === "reconnect" && streamCalls > 1) {
        // The score arrives before the next playlist refresh succeeds.
        return json({ ...fixtures, recordings: { s1: [
          { file: "p1_a1.ts", changes: [[0, "own", 6], [0, "opponent", 8]], last: 1 },
        ] } });
      }
      return json(path.includes("empty") ? { recordings: {} } : fixtures);
    }
    if (path === "/film.m3u8") {
      playlists++;
      if (mode === "reconnect" && playlists === 2) return route.abort("internetdisconnected");
      const added = mode === "reconnect" && playlists >= 3 ? "\n#EXTINF:12,\n/s1/p1_a1.ts" : "";
      return route.fulfill({ body: "#EXTM3U\n#EXTINF:12,\n/s1/" + file + added });
    }
    if (path === "/api/sponsors") return json({ surfaces: { scoreboard: [
      { id: "s", name: "Testpartner", logoUrl: "/graphics/demo.svg", variant: "premium" },
    ] } });
    if (path === "/api/sponsors/events") {
      events.push(req.postDataJSON());
      return route.fulfill({ status: 204 });
    }
    if (path === "/api/admin/graphics/club/default") {
      settings.club.theme = req.postDataJSON().theme;
      writes.push(settings.club.theme);
      return json({ theme: settings.club.theme });
    }
    if (path === "/api/admin/graphics/club/intervals") {
      if (settings.club.intervals.length) return route.fulfill({ status: 409, json: { message: "Datumen överlappar" } });
      settings.club.intervals.push({ ...req.postDataJSON(), id: "rule" });
      return json(settings.club.intervals[0]);
    }
    if (path === "/api/admin/graphics/layout") {
      assert.equal(req.method(), "PUT");
      settings.layout = req.postDataJSON().layout;
      writes.push({ layout: settings.layout });
      return json({ layout: settings.layout });
    }
    if (path === "/api/admin/graphics/period-card") {
      assert.equal(req.method(), "PUT");
      settings.periodCard = req.postDataJSON().enabled;
      writes.push({ periodCard: settings.periodCard });
      return json({ enabled: settings.periodCard });
    }
    if (path.match(/^\/api\/admin\/graphics\/streams\/[^/]+\/card$/)) {
      assert.equal(req.method(), "POST");
      writes.push({ card: path });
      return json({ file });
    }
    if (path === "/api/admin/graphics") return json({
      themes: THEMES,
      streams: [{ id: "s1", own: own.name, opponent: opponent.name }],
      settings,
      teams: [own, opponent], matches: [], timezone: "Europe/Stockholm",
    });
    if (path === "/api/admin/graphics/preview") return json({
      date: "2026-12-23", theme: req.postDataJSON().defaultTheme || "standard", source: "club-default", version: "1",
    });
    if (path.endsWith(".ograf.json")) {
      manifests++;
      if (mode === "slow") return new Promise(resolve => setTimeout(resolve, 3300)).then(() => route.fulfill({ path: "dist" + path }));
      if (mode === "broken") return json({ main: "https://example.invalid/untrusted.js" });
    }
    if (path.startsWith("/assets/") || path.startsWith("/graphics/")) return route.fulfill({ path: "dist" + path });
    return route.fulfill({ status: 404 });
  });
  try {
    await page.goto("https://courtside.test/match/pilot");
    await page.evaluate(enabled => { window.COURTSIDE_CONFIG = { ograf: enabled }; }, mode !== "off");
    await page.addScriptTag({ content: driver });
    await page.evaluate(() => showScoreboard({ stream: "s1" }));
    async function checkPlacement(frame) {
      // The controls can wrap to several rows on a phone.
      for (const controls of [true, false]) {
        await page.evaluate(flag => dom.wrapper.classList.toggle("show-controls", flag), controls);
        const picture = await page.locator(".scorebug-layer").boundingBox();
        const bar = await page.locator("#controls").boundingBox();
        const box = await frame.boundingBox();
        const bottom = controls ? bar.y : picture.y + picture.height;
        assert.ok(box.y >= picture.y && Math.abs(box.x - picture.x - 8) <= 1 &&
          Math.abs(bottom - box.y - box.height - 8) <= 1,
          JSON.stringify({ mode, controls, picture, bar, box }));
      }
    }
    const old = page.locator(".scorebug");
    const graphic = page.locator(selectors);
    if (["off", "broken", "slow"].includes(mode)) {
      await old.waitFor();
      await page.waitForTimeout(mode === "slow" ? 3700 : 150);
      assert.equal(manifests, mode === "off" ? 0 : 1);
      assert.equal(await graphic.count(), 0);
      assert.equal(await old.locator(".scorebug-score").first().textContent(), "0");
      await checkPlacement(old);
      return;
    }
    await graphic.locator(".board").waitFor();
    await graphic.locator(".sponsor").waitFor();
    if (mode === "cards") {
      const rail = page.locator(".has-score-rail [data-rail=true]");
      await rail.waitFor();
      const large = graphic.locator('[data-large="true"]');
      assert.equal(await large.count(), 0);
      await large.waitFor({ timeout: 7000 });
      assert.equal(await page.locator(".has-score-rail").count(), 0);
      await checkPlacement(large.locator(".frame"));
      assert.equal(await large.locator(".own .team-name").textContent(), own.name);
      assert.equal(await large.locator(".opponent .team-name").textContent(), opponent.name);
      assert.equal(await large.locator(".sponsor").isVisible(), true);
      assert.equal(await large.locator(".opponent .score").textContent(), "8");
      // The clock can be stationary while video is playing. Only the video
      // controls the scenery, independently of new score messages.
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await page.evaluate(() => {
        Object.defineProperties(dom.video, {
          paused: { writable: true, value: true },
          readyState: { writable: true, value: 4 },
          seeking: { writable: true, value: false },
        });
      });
      for (const [paused, seeking, readyState] of [
        [true, false, 4], [false, false, 4], [false, true, 4], [false, false, 2], [false, false, 4],
      ]) {
        await page.evaluate(values => { Object.assign(dom.video, values); }, { paused, seeking, readyState });
        await page.waitForFunction(expected => {
          const art = document.querySelector("courtside-scoreboard-1").shadowRoot.querySelector(".snow");
          return art && getComputedStyle(art).animationPlayState === expected;
        }, paused || seeking || readyState < 3 ? "paused" : "running");
      }
      await page.evaluate(() => { dom.video.currentTime = 10; });
      await rail.waitFor();
      assert.equal(await graphic.locator(".own .team-name").innerText(), own.shortName);
      await page.evaluate(() => { dom.video.currentTime = 9.99; });
      await large.waitFor();
      await page.evaluate(() => { state.isVodMode = true; showScoreboard({ vod: "s1" }); });
      await large.waitFor();
      assert.equal(await large.locator(".period").textContent(), "Period 2");
      await page.evaluate(() => {
        dom.video.currentTime = 10.2;
        Object.defineProperties(dom.video, { videoWidth: { value: 1920 }, videoHeight: { value: 1080 } });
        const corner = document.createElement("span");
        corner.className = "sponsor-corner";
        dom.wrapper.append(corner);
        dom.wrapper.classList.add("show-controls");
      });
      await rail.waitFor();
      // The 14% column is outside the complete video, even in portrait fullscreen.
      for (const [width, height] of [[320, 0], [375, 812], [812, 375]]) {
        await page.evaluate(({ width, height }) => {
          dom.wrapper.classList.toggle("expanded-player", !!height);
          Object.assign(dom.wrapper.style, { width: width + "px", height: height ? height + "px" : "" });
          dom.video.dispatchEvent(new Event("resize"));
        }, { width, height });
        const panel = await graphic.boundingBox();
        const video = await page.locator("#video").boundingBox();
        const expectedHeight = Math.min(video.height, video.width * 9 / 16);
        assert.ok(Math.abs(panel.width - width * .14) < 1 && Math.abs(panel.height - expectedHeight) < 1 &&
          Math.abs(panel.x - video.x - video.width) < 1 &&
          Math.abs(panel.y + panel.height / 2 - video.y - video.height / 2) < 1,
          JSON.stringify({ panel, video, width, height }));
        for (const selector of ["#controls", ".sponsor-corner"]) {
          const el = await page.locator(selector).boundingBox();
          assert.ok(el.x + el.width <= panel.x + 1, selector + " overlaps score panel");
        }
      }
      await page.evaluate(() => { state.isPlayingHighlights = true; });
      await rail.waitFor({ state: "hidden" });
      assert.equal(await page.locator(".has-score-rail").count(), 0);
      await page.evaluate(() => { state.isPlayingHighlights = false; });
      await rail.waitFor();
      await graphic.evaluate(el => {
        el.updateAction = () => Promise.reject(Error("Test"));
        dom.video.currentTime = 1;
      });
      await old.waitFor();
      assert.equal(await page.locator(".has-score-rail").count(), 0);
      return;
    }
    if (mode === "reconnect") {
      // Simulate the player's playlist path without HLS.js, using real poll intervals.
      const failed = page.waitForEvent("requestfailed", {
        predicate: request => request.url().endsWith("film.m3u8"), timeout: 7000,
      });
      await page.evaluate(() => { dom.video.currentTime = 12.5; });
      await graphic.locator(".board").waitFor({ state: "hidden" });
      await failed;
      assert.equal(await graphic.locator(".board").isVisible(), false);
      await graphic.locator(".board").waitFor({ timeout: 7000 });
      assert.equal(await graphic.locator(".own .score").textContent(), "6");
      assert.equal(await graphic.locator(".opponent .score").textContent(), "8");
      assert.equal(await page.locator(".scorebug-layer").count(), 1);
      assert.equal(await old.isVisible(), false);
      assert.ok(playlists >= 3);
      return;
    }
    if (mode === "measure") {
      await graphic.scrollIntoViewIfNeeded();
      const seen = () => page.waitForResponse(r => r.url().endsWith("/api/sponsors/events"), { timeout: 15000 });
      let event = seen();
      assert.equal((await event).request().postDataJSON().mode, "live");
      event = seen();
      await page.evaluate(() => { state.isVodMode = true; showScoreboard({ vod: "s1" }); });
      assert.equal((await event).request().postDataJSON().mode, "replay");
      assert.equal(events.length, 2);
      return;
    }
    assert.equal(await graphic.locator(".scoreboard").getAttribute("data-theme"), "christmas");
    assert.equal(await old.isVisible(), false);
    for (const [time, score, period, clock] of samples) {
      const actual = await page.evaluate(async t => {
        dom.video.currentTime = t;
        await new Promise(requestAnimationFrame);
        const host = document.querySelector("courtside-scoreboard-1");
        const root = host.shadowRoot;
        return [".own .score", ".period", ".clock"].map(s => root.querySelector(s).textContent)
          .concat(root.querySelector(".board").getAttribute("aria-label") === document.querySelector(".scorebug").getAttribute("aria-label"));
      }, time);
      assert.deepEqual(actual, [score, period, clock, true], "Videotid " + time);
    }
    await checkPlacement(graphic.locator(".frame"));
    // The upper-right sponsor and bottom-left score may share horizontal space.
    await page.evaluate(() => {
      const corner = document.createElement("span");
      corner.className = "sponsor-corner";
      dom.wrapper.append(corner);
      dom.video.currentTime = 1.25;
    });
    await graphic.locator(".clock").waitFor();
    const board = await graphic.locator(".board").boundingBox();
    const corner = await page.locator(".sponsor-corner").boundingBox();
    assert.ok(board.y >= corner.y + corner.height || board.x + board.width <= corner.x);
    await page.evaluate(() => {
      document.querySelector(".sponsor-corner").remove();
      dom.video.currentTime = 7.6;
    });
    await graphic.locator(".board").waitFor({ state: "hidden" });
    await page.evaluate(() => {
      dom.video.dispatchEvent(new Event("seeking"));
      dom.video.currentTime = 1;
    });
    await graphic.locator(".board").waitFor();
    assert.equal(await graphic.locator(".is-new").count(), 0);
    await page.evaluate(() => { state.isPlayingHighlights = true; });
    await graphic.locator(".board").waitFor({ state: "hidden" });
    await page.evaluate(() => { state.isPlayingHighlights = false; });
    await graphic.locator(".board").waitFor();
    await page.evaluate(() => {
      dom.wrapper.style.removeProperty("width");
      dom.wrapper.requestFullscreen = dom.wrapper.webkitRequestFullscreen = undefined;
      dom.fullscreenBtn.click();
    });
    await page.locator(".expanded-player").waitFor();
    for (const size of [{ width: 375, height: 812 }, { width: 812, height: 375 }]) {
      await page.setViewportSize(size);
      await page.waitForFunction(({ width, height }) =>
        dom.wrapper.clientWidth === width && dom.wrapper.clientHeight === height, size);
      const bounds = await graphic.locator(".board").boundingBox();
      assert.ok(bounds.x >= 0 && bounds.y >= 0);
      assert.ok(bounds.x + bounds.width <= size.width && bounds.y + bounds.height <= size.height);
    }
    await page.setViewportSize({ width: 854, height: 640 });
    await page.keyboard.press("Escape");
    assert.equal(await page.locator(".expanded-player").count(), 0);
    assert.equal(await graphic.isVisible(), true);
    await page.evaluate(() => {
      document.querySelector("courtside-scoreboard-1").updateAction = () => Promise.reject(Error("Test"));
      dom.video.currentTime = 0;
    });
    await old.waitFor();
    assert.equal(await graphic.count(), 0);
    await page.evaluate(() => {
      showScoreboard({ stream: "empty" });
      state.isVodMode = true;
      state.hls = { levels: [{ details: { fragments: [{ relurl: "/s1/p1_a0.ts", start: 0, duration: 12 }] } }], currentLevel: 0 };
      showScoreboard({ vod: "s1" });
    });
    await graphic.locator(".sponsor").waitFor();
    assert.equal(await page.locator(".scorebug-layer").count(), 1);
    // A pending action must neither resurrect a closed board nor replace its successor.
    await graphic.evaluate(el => {
      el.updateAction = () => new Promise(resolve => { window.finishUpdate = resolve; });
      dom.video.currentTime = 1;
    });
    await page.waitForFunction(() => !!window.finishUpdate);
    await page.evaluate(() => {
      showScoreboard({ vod: "next" });
      window.finishUpdate();
    });
    await graphic.locator(".own .score").waitFor();
    assert.equal(await graphic.count(), 1);
    await page.evaluate(() => {
      hideScoreboard();
      dom.adminView.classList.remove("hidden");
      showAdminPage("graphics");
    });
    await graphic.locator(".board").waitFor();
    await page.locator('#graphicsAdmin [name="demo"]').check();
    await page.locator('#graphicsAdmin [name="large"]').check();
    for (const theme of ["standard", "christmas", "newyear", "valentine", "spring", "autumn", "halloween", "easter"]) {
      await page.locator('#graphicsAdmin [name="theme"]').first().selectOption(theme);
      await graphic.locator(`[data-large="true"][data-theme="${theme}"] .sponsor`).waitFor();
    }
    await graphic.locator('[data-theme="easter"] .sponsor').waitFor();
    assert.deepEqual(writes, []);
    const layout = page.locator('#graphicsAdmin [name="layout"]');
    assert.equal(await layout.inputValue(), "corner");
    await layout.selectOption("right");
    await page.locator("#graphicsAdmin [data-save]").click();
    await page.locator("#graphicsAdmin [data-saved]", { hasText: "Sparat val · Påsk" }).waitFor();
    assert.deepEqual(writes, ["easter"]);
    await page.locator('[name="periodCard"]').check();
    await page.locator("[data-period-status]", { hasText: "Sparat" }).waitFor();
    assert.equal(await page.locator('[name="cardStream"]').inputValue(), "s1");
    await page.locator("[data-show-card]").click();
    await page.locator("[data-card-status]", { hasText: "inlagd" }).waitFor();
    assert.deepEqual(writes, ["easter", { periodCard: true }, { card: "/api/admin/graphics/streams/s1/card" }]);
    assert.equal(await layout.inputValue(), "right");
    const preview = page.locator(".graphic-preview-right");
    await preview.locator("[data-rail=true]").waitFor();
    const stage = await preview.boundingBox();
    const panel = await preview.locator(selectors).boundingBox();
    assert.ok(Math.abs(panel.width / stage.width - .14) < .002 && Math.abs(stage.height - panel.height) < 1);
    assert.equal(writes.length, 3);
    await page.locator("[data-save-layout]").click();
    await page.locator("[data-layout-status]", { hasText: "sparats" }).waitFor();
    assert.deepEqual(writes.at(-1), { layout: "right" });
    await page.locator('#graphicsAdmin [name="large"]').check();
    await graphic.locator('[data-large="true"]').waitFor();
    assert.equal(await preview.count(), 0);
    const add = page.locator("#graphicsAdmin form").last();
    for (let attempt = 0; attempt < 2; attempt++) {
      await add.locator('[name="from"]').fill("2026-12-23");
      await add.locator('[name="to"]').fill("2026-12-27");
      await add.locator('[type="submit"]').click();
      if (!attempt) await page.locator("#graphicsAdmin form").nth(1).waitFor();
    }
    await page.getByText("Datumen överlappar", { exact: true }).waitFor();
    assert.equal(await add.locator('[name="from"]').inputValue(), "2026-12-23");
    await page.evaluate(() => showAdminPage("overview"));
    assert.equal(await graphic.count(), 0);
    assert.deepEqual(events, []);
    assert.ok(streamCalls >= 2);
  } finally {
    await page.close();
    assert.deepEqual(errors, []);
  }
}

for (const engine of [chromium, webkit]) {
  const browser = await engine.launch();
  try {
    for (const mode of ["off", "broken", "slow", "on", "cards", "reconnect", ...(engine === chromium ? ["measure"] : [])]) {
      await scenario(browser, mode);
      console.log(engine.name(), mode, "OK");
    }
  } finally {
    await browser.close();
  }
}
