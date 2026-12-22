// From the repository root, run after npm run build --prefix web:
// node web/tests/ograf-hls.mjs [--refresh-reference] [--rail] [--camera]
// Requires ffmpeg with libx264 and an installed Google Chrome (Playwright channel "chrome").
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { build } from "esbuild";
import { chromium } from "playwright";

const rail = process.argv.includes("--rail");
const camera = process.argv.includes("--camera");
const fixtureFile = process.env.COURTSIDE_OGRAF_TEST_TIMELINE_FILE;
const fromApi = fixtureFile ? JSON.parse(await readFile(fixtureFile, "utf8")) : null;
const web = fileURLToPath(new URL("../", import.meta.url));
const reference = fileURLToPath(new URL("../../docs/ograf-reference.png", import.meta.url));
const html = (await readFile(join(web, "dist/index.html"), "utf8")).replace(/<script[^>]*><\/script>/g, "");
const driver = (await build({
  stdin: {
    contents: `
      import Hls from 'hls.js';
      import { state, dom, initDom } from './modules/state.js';
      import { showScoreboard, holdFinalScore } from './modules/scoreboard.js';
      initDom();
      dom.playerView.classList.remove('hidden');
      dom.overlay.classList.add('hidden');
      dom.wrapper.style.width = '320px';
      dom.video.muted = true;
      state.currentStatus = 'live';
      state.currentStreamUrl = '/match/fixture.m3u8';
      const hls = state.hls = new Hls({ startPosition: 0 });
      const levels = [], errors = [], frames = [];
      hls.on(Hls.Events.LEVEL_LOADED, (_, { details }) => levels.push(details.fragments.length));
      hls.on(Hls.Events.ERROR, (_, error) => { if (error.fatal) errors.push(error.details); });
      hls.loadSource(state.currentStreamUrl);
      hls.attachMedia(dom.video);
      showScoreboard({ stream: 'fixture' });
      const oldScore = () => document.querySelector('.scorebug-score')?.textContent;
      const newScore = () => document.querySelector('courtside-scoreboard-1')
        ?.shadowRoot.querySelector('.own .score')?.textContent;
      let capture = true;
      function sample(_, { mediaTime }) {
        if (!capture) return;
        const oldValue = oldScore();
        const newValue = newScore();
        if (!dom.video.seeking && !dom.video.paused) frames.push({ mediaTime, oldValue, newValue });
        dom.video.requestVideoFrameCallback(sample);
      }
      dom.video.requestVideoFrameCallback(sample);
      Object.assign(window, { video: dom.video, levels, errors, frames, oldScore, newScore,
        pauseLive: () => { state.currentStatus = 'paused'; showScoreboard({ stream: 'fixture' }); },
        live: () => { state.isVodMode = false; state.currentStatus = 'live'; showScoreboard({ stream: 'fixture' }); },
        replay: () => { state.isVodMode = true; showScoreboard({ vod: 'fixture' }); },
        holdFinalScore,
        stopCapture: () => { capture = false; },
      });
    `,
    resolveDir: web,
  },
  bundle: true, format: "iife", target: "es2015", write: false,
})).outputFiles[0].text;

const own = { id: "A", own: true, name: "Havsvik Basket", shortName: "HAV", color: "#994411" };
const opponent = { id: "B", own: false, name: "Åsby Basket", shortName: "ÅSB", color: "#224488" };
const fps = 30;
const segmentLength = 2;
const initialSegments = 4;
const totalSegments = 7;
const teams = { own: own.name, opponent: opponent.name };
const entries = Array.from({ length: totalSegments }, (_, index) => ({
  file: `p1_${index}.ts`,
  changes: [
    [0, "synced", true], [0, "own", index * 2], [0, "opponent", 8], [0, "period", 2],
    [0, "clock", [6100 - index * 20, -1, 100, 0]], [1, "own", (index + 1) * 2],
  ],
  last: segmentLength,
  ...(camera && { matchAnchors: Array.from({ length: 10 }, (_, step) => [step / 5, 1000 * index * segmentLength + step * 200]) }),
}));
const cameraEvents = fromApi?.events ?? [
  { id: "large", version: 1, matchId: "match", matchTimeMs: 500, type: "show-scoreboard", durationMs: 1800 },
  { id: "panel", version: 1, matchId: "match", matchTimeMs: 3500, type: "show-panel", durationMs: 3000 },
  { id: "stop", version: 1, matchId: "match", matchTimeMs: 4500, type: "close", targetId: "panel" },
  { id: "timeout", version: 1, matchId: "match", matchTimeMs: 5000, type: "timeout" },
  { id: "resume", version: 1, matchId: "match", matchTimeMs: 5500, type: "resume" },
  { id: "picture", version: 1, matchId: "match", matchTimeMs: 5800, type: "first-frame" },
  { id: "end", version: 1, matchId: "match", matchTimeMs: 12000, type: "final", reason: "confirmed" },
];

async function probe(browser, directory, ograf) {
  const page = await browser.newPage({ viewport: { width: 375, height: 640 }, deviceScaleFactor: 1 });
  page.setDefaultTimeout(12_000);
  const pageErrors = [];
  const sponsorEvents = [];
  let exposed = initialSegments;
  let pausedLive = false;
  page.on("pageerror", error => pageErrors.push(error.message));
  await page.route("**/*", route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/match/fixture") return route.fulfill({ contentType: "text/html", body: html });
    if (path === "/api/sponsors/events") {
      sponsorEvents.push(route.request().postDataJSON());
      return route.fulfill({ status: 204 });
    }
    if (path === "/api/sponsors") return route.fulfill({ json: {
      surfaces: { scoreboard: [{ id: "sponsor-1", name: "Test Sponsor", logoUrl: "/test-logo.svg" }] },
    } });
    if (path === "/test-logo.svg") return route.fulfill({ contentType: "image/svg+xml", body:
      '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><rect width="80" height="40" fill="red"/></svg>' });
    if (path === "/api/teams") return route.fulfill({ json: [own, opponent] });
    if (["/api/streams/fixture/scoreboard", "/api/vod/fixture/scoreboard"].includes(path)) return route.fulfill({
      json: { teams, graphics: { theme: "standard", version: "1", layout: rail ? "right" : "corner", ...(camera && { cameraControlled: true }) },
        ...(camera && { matchId: fromApi?.matchId ?? "match",
          events: pausedLive ? cameraEvents.filter(event => event.matchTimeMs <= 5000) : cameraEvents }),
        recordings: { fixture: entries } },
    });
    if (path === "/match/fixture.m3u8") {
      const playlist = ["#EXTM3U", "#EXT-X-VERSION:3", "#EXT-X-TARGETDURATION:2", "#EXT-X-MEDIA-SEQUENCE:0", "#EXT-X-PLAYLIST-TYPE:EVENT"];
      for (const { file } of entries.slice(0, exposed)) playlist.push("#EXTINF:2.000000,", `/fixture/${file}`);
      if (exposed === totalSegments) playlist.push("#EXT-X-ENDLIST");
      return route.fulfill({
        contentType: "application/vnd.apple.mpegurl", headers: { "cache-control": "no-store" },
        body: playlist.join("\n") + "\n",
      });
    }
    if (path.startsWith("/fixture/")) return route.fulfill({
      contentType: "video/mp2t", path: join(directory, path.split("/").at(-1)),
    });
    if (path.startsWith("/assets/") || path.startsWith("/graphics/")) return route.fulfill({ path: join(web, "dist", path) });
    return route.fulfill({ status: 404 });
  });
  try {
    await page.goto("https://courtside.test/match/fixture");
    await page.evaluate(enabled => { window.COURTSIDE_CONFIG = { ograf: enabled }; }, ograf);
    await page.addScriptTag({ content: driver });
    await page.waitForFunction(count => levels.includes(count) && video.readyState >= 2, initialSegments);
    await page.waitForFunction(enabled => oldScore() === "0" && (!enabled || newScore() === "0"), ograf);
    await page.locator(ograf ? "courtside-scoreboard-1 .board" : ".scorebug").waitFor();
    if (camera) {
      const large = page.locator("courtside-scoreboard-1 [data-large=true] .board");
      const side = page.locator(".has-score-rail [data-rail=true] .board");
      const seek = async time => {
        await page.evaluate(target => { video.pause(); video.currentTime = target; }, time);
        await page.waitForFunction(target => !video.seeking && Math.abs(video.currentTime - target) < 1 / 30, time);
      };
      await seek(1.1);
      await large.waitFor();
      await page.locator("courtside-scoreboard-1 [data-large=true] .sponsor img").waitFor();
      assert.ok(await page.locator("courtside-scoreboard-1 [data-large=true] .sponsor img").evaluate(img => img.complete && img.naturalWidth > 0));
      await large.waitFor({ state: "hidden", timeout: 3000 });
      assert.ok(Math.abs(await page.evaluate(() => video.currentTime) - 1.1) < 1 / 30);
      await seek(1.3);
      assert.equal(await large.isVisible(), false);
      await seek(3.8);
      await side.waitFor();
      await page.locator(".has-score-rail [data-rail=true] .sponsor img").waitFor();
      assert.ok(await page.locator(".has-score-rail [data-rail=true] .sponsor img").evaluate(img => img.complete && img.naturalWidth > 0));
      await seek(4.8);
      await side.waitFor({ state: "hidden" });
      await seek(5.2);
      await side.locator(".period span:visible").filter({ hasText: "TIMEOUT" }).waitFor();
      await seek(6);
      await side.waitFor({ state: "hidden" });
      exposed = totalSegments;
      await page.waitForFunction(count => levels.includes(count), totalSegments);
      pausedLive = true;
      await page.evaluate(() => pauseLive());
      await side.locator(".period span:visible").filter({ hasText: "TIMEOUT" }).waitFor();
      await page.waitForTimeout(5100);
      assert.equal(await side.locator(".period span:visible").filter({ hasText: "TIMEOUT" }).isVisible(), true);
      pausedLive = false;
      await page.evaluate(() => replay());
      await seek(1.1);
      await large.waitFor();
      await page.waitForTimeout(1800);
      assert.equal(await large.isVisible(), true);
      await seek(2.7);
      await large.waitFor({ state: "hidden" });
      await seek(11.5);
      const small = page.locator("courtside-scoreboard-1 .board");
      await small.waitFor();
      await page.locator("courtside-scoreboard-1 .sponsor img").waitFor();
      assert.ok(await page.locator("courtside-scoreboard-1 .sponsor img").evaluate(img => img.complete && img.naturalWidth > 0));
      await page.waitForTimeout(6000);
      await page.evaluate(() => document.querySelector('#videoWrapper').classList.add('sponsor-reel'));
      await page.waitForTimeout(6000);
      assert.equal(sponsorEvents.length, 0, "Reklam ska avbryta sammanhängande visningstid");
      await page.evaluate(() => document.querySelector('#videoWrapper').classList.remove('sponsor-reel'));
      await page.waitForTimeout(11000);
      assert.equal(sponsorEvents.length, 1);
      assert.deepEqual((({ sponsorId, surface, kind, mode, vod }) => ({ sponsorId, surface, kind, mode, vod }))(sponsorEvents[0]),
        { sponsorId: "sponsor-1", surface: "scoreboard", kind: "seen", mode: "replay", vod: "fixture" });
      await seek(12.2);
      await page.evaluate(() => { window.finalDone = false; holdFinalScore().then(() => { window.finalDone = true; }); });
      await large.locator(".short-label").filter({ hasText: "SLUTRESULTAT" }).waitFor();
      const frozenAt = await page.evaluate(() => video.currentTime);
      await page.waitForTimeout(9500);
      assert.equal(await page.evaluate(() => finalDone), false);
      assert.equal(await page.evaluate(() => video.currentTime), frozenAt);
      await page.waitForFunction(() => finalDone);
      await large.waitFor({ state: "hidden" });
      await page.evaluate(() => live());
      await seek(11.5);
      await small.waitFor();
      await page.evaluate(async () => {
        await video.play();
        window.finalDone = false;
        holdFinalScore().then(() => { window.finalDone = true; });
      });
      await large.locator(".short-label").filter({ hasText: "SLUTRESULTAT" }).waitFor();
      assert.equal(await page.evaluate(() => video.ended), true);
      await page.waitForFunction(() => finalDone);
      await large.waitFor({ state: "hidden" });
      assert.deepEqual(pageErrors, []);
      return null;
    }
    if (rail && ograf) await page.locator(".has-score-rail [data-rail=true]").waitFor();
    await page.evaluate(() => video.play());
    await page.waitForFunction(() => video.currentTime >= 2.25);
    const pausedAt = await page.evaluate(() => { video.pause(); return video.currentTime; });
    exposed = 6;
    await page.waitForFunction(() => levels.includes(6));
    assert.deepEqual(await page.evaluate(() => [video.paused, video.currentTime, oldScore()]), [true, pausedAt, "2"]);
    exposed = totalSegments;
    await page.waitForFunction(count => levels.includes(count), totalSegments);
    await page.evaluate(() => video.play());
    await page.waitForFunction(() => video.currentTime >= 11.55);
    await page.evaluate(() => { video.pause(); stopCapture(); });

    // Both seeks remain paused, one backwards across segments and one into the appended media.
    for (const [time, score] of [[0.5, "0"], [9.5, "10"]]) {
      await page.evaluate(target => { video.currentTime = target; }, time);
      await page.waitForFunction(({ time, score, ograf }) => video.paused && !video.seeking &&
        Math.abs(video.currentTime - time) < 1 / 30 && oldScore() === score && (!ograf || newScore() === score),
      { time, score, ograf });
      if (ograf) assert.equal(await page.locator("courtside-scoreboard-1 .is-new").count(), 0);
    }
    if (!ograf && process.argv.includes("--refresh-reference")) {
      assert.equal((await page.locator("#videoWrapper").boundingBox()).width, 320);
      await page.locator("#videoWrapper").screenshot({ path: reference, animations: "disabled" });
    }
    const result = await page.evaluate(() => ({ frames, levels, errors }));
    assert.deepEqual(result.errors, []);
    assert.deepEqual(pageErrors, []);
    return result;
  } finally {
    await page.close();
  }
}

function frameOf(frames, field, score, eventTime) {
  const frame = frames.find(sample => Math.abs(sample.mediaTime - eventTime) < 0.3 && sample[field] === String(score));
  assert.ok(frame, `Saknar poäng ${score} vid videotid ${eventTime} för ${field}`);
  return Math.round(frame.mediaTime * fps);
}

const directory = await mkdtemp(join(tmpdir(), "courtside-ograf-hls-"));
let browser;
try {
  await promisify(execFile)("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", `testsrc2=size=640x360:rate=${fps}`,
    "-t", String(totalSegments * segmentLength), "-an", "-c:v", "libx264", "-preset", "ultrafast",
    "-pix_fmt", "yuv420p", "-g", String(fps * segmentLength), "-sc_threshold", "0",
    "-f", "hls", "-hls_time", String(segmentLength), "-hls_list_size", "0",
    "-hls_segment_filename", join(directory, "p1_%d.ts"), join(directory, "generated.m3u8"),
  ]);
  browser = await chromium.launch({ channel: "chrome" });
  if (camera) {
    await probe(browser, directory, true);
    console.log("Kamerastyrd HLS: frusen livebild, riktat stopp, paus, och slutbild i fördröjd live och repris OK.");
  } else {
    const baseline = await probe(browser, directory, false);
    const pilot = await probe(browser, directory, true);
    const changes = [1, 3, 5, 7, 9, 11].map(time => {
      const score = time + 1;
      const old = frameOf(baseline.frames, "oldValue", score, time);
      const oldOnPilot = frameOf(pilot.frames, "oldValue", score, time);
      const next = frameOf(pilot.frames, "newValue", score, time);
      return { time, score, old, oldOnPilot, next, difference: next - oldOnPilot };
    });
    console.table(changes);
    const max = Math.max(...changes.map(change => Math.abs(change.difference)));
    assert.ok(max <= 1, `OGraf avvek med upp till ${max} bildrutor vid ${fps} fps`);
    console.log(`Spelistan växte ${[...new Set(pilot.levels)].join(" → ")} segment. Paus och båda spolningarna OK. Maximal extra avvikelse: ${max} bildrutor.`);
  }
} finally {
  await browser?.close();
  await rm(directory, { recursive: true, force: true });
}
