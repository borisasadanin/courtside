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
    const page = await browser.newPage({
      viewport: { width: 1008, height: 600 },
      reducedMotion: "reduce",
    });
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
    const examples = await page.evaluate(async themes => {
      customElements.define("test-board", (await import("/scoreboard.js")).default);
      const examples = [];
      for (const { id, name } of themes) {
        const data = await (await fetch("/examples/" + id + ".json")).json();
        examples.push(data);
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
      return examples;
    }, THEMES);
    const reducedMotionFailures = await page.evaluate(() =>
      [...document.querySelectorAll("test-board")].flatMap(el =>
        el.shadowRoot.getAnimations().length
          ? [el.shadowRoot.querySelector(".scoreboard").dataset.theme]
          : []));
    assert.deepEqual(reducedMotionFailures, [], engine.name() + " themes with reduced motion still animated");
    if (engine === chromium && process.argv.includes("--refresh-gallery")) {
      await page.screenshot({ path: "../docs/ograf-teman.png", fullPage: true });
    }
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const motionFailures = await page.evaluate(async examples => {
      const errors = [];
      const liveContent = ".team-name, .score, .period, .clock, .sponsor-copy";

      for (const [i, el] of [...document.querySelectorAll("test-board")].entries()) {
        const { theme, clock } = examples[i];
        const root = el.shadowRoot;
        const report = message => errors.push(theme + ": " + message);
        // ShadowRoot includes CSS animations on pseudo-elements inside the board.
        const animations = () => root.getAnimations().filter(animation => animation instanceof CSSAnimation);
        const isDecoration = ({ effect }) => {
          const target = effect.target;
          return target?.closest(".season-art") ||
            (effect.pseudoElement && target?.matches(".scoreboard, .frame, .board"));
        };
        const contentBoxes = () => [...root.querySelectorAll(liveContent)].map(node => {
          const text = document.createRange();
          text.selectNodeContents(node);
          return [node.getBoundingClientRect(), text.getBoundingClientRect()]
            .flatMap(({ x, y, width, height }) => [x, y, width, height]);
        });
        const expectStill = context => {
          if (root.getAnimations().length) report(context + " animated");
        };

        await el.stopAction();
        await el.updateAction({ data: { large: false } });
        await el.playAction({ goto: 0 });
        expectStill("corner board");
        await el.stopAction();
        await el.updateAction({ data: { large: true } });
        await el.playAction({ goto: 0, skipAnimation: true });
        expectStill("playAction with skipAnimation");
        const stillBoxes = contentBoxes();

        await el.stopAction();
        await el.playAction({ goto: 0 });
        const active = animations();
        if (!active.some(animation => isDecoration(animation) && animation.playState === "running")) {
          report("large board has no running decorative CSS animation");
        }
        if (active.some(animation => !isDecoration(animation))) report("large board animated outside the decoration");
        // Seek through the declared animation durations to compare the live
        // text and its containers at repeatable points in both browsers.
        for (const animation of active) animation.pause();
        for (const progress of [0, 0.25, 0.5, 0.75]) {
          for (const animation of active) {
            const { delay, duration } = animation.effect.getComputedTiming();
            animation.currentTime = delay + duration * progress;
          }
          const moved = contentBoxes().some((box, index) =>
            box.some((value, axis) => Math.abs(value - stillBoxes[index][axis]) > 0.25));
          if (moved) {
            report("live content changed position or size during the animation");
            break;
          }
        }

        const newClock = clock === "8,7" ? "9,8" : "8,7";
        const times = active.map(animation => animation.currentTime);
        await el.updateAction({ data: { clock: newClock } });
        if (root.querySelector(".clock").textContent !== newClock) report("clock update was not displayed");
        const afterUpdate = animations();
        if (afterUpdate.length !== active.length || active.some((animation, index) =>
          !afterUpdate.includes(animation) || animation.currentTime !== times[index])) {
          report("clock update interrupted or restarted the animation");
        }

        await el.stopAction();
        expectStill("stopped board");
        if (root.querySelector(".board").getClientRects().length) report("stopped board is still visible");
        await el.updateAction({ data: { clock } });
        await el.playAction({ goto: 0, skipAnimation: true });
      }
      return errors;
    }, examples);
    assert.deepEqual(motionFailures, [], engine.name() + " theme animation");
    for (const [width, height] of [[320, 180], [1280, 720]]) {
      for (const withSponsor of [true, false]) {
        for (const mode of ["corner", "large", "large with long names"]) {
          const failures = await page.evaluate(async ({ width, height, withSponsor, mode, examples }) => {
            const errors = [];
            const large = mode !== "corner";
            const [minInset, maxInset] = width === 320 ? [7, 9] : [14, 23];
            const longName = "Stockholms Basketklubb Östra Skärgården Flickor U16 Lag Blå";
            const fallbackSponsor = examples.find(data => data.sponsor).sponsor;
            const contains = (outer, inner) =>
              inner.left >= outer.left - 1 && inner.right <= outer.right + 1 &&
              inner.top >= outer.top - 1 && inner.bottom <= outer.bottom + 1;
            const overlaps = (a, b) =>
              Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 &&
              Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;

            for (const [i, el] of [...document.querySelectorAll("test-board")].entries()) {
              const stage = el.parentElement;
              stage.style.width = width + "px";
              stage.style.height = height + "px";
              const { theme, own, opponent, sponsor } = examples[i];
              const report = message => errors.push(theme + ": " + message);
              // Cover long names both with and without team badges.
              const longNames = mode === "large with long names";
              const teams = [own, opponent].map(team => longNames
                ? { ...team, name: longName, logoUrl: i % 2 ? null : team.logoUrl }
                : team);
              await el.updateAction({ data: {
                large, own: teams[0], opponent: teams[1],
                sponsor: withSponsor ? sponsor ?? fallbackSponsor : null,
              } });
              const root = el.shadowRoot;
              // The board reveals newly added logos in their load handlers.
              await Promise.all([...root.querySelectorAll("img[src]")].map(img =>
                img.hidden
                  ? Promise.all([img.decode(), new Promise(resolve => img.addEventListener("load", resolve, { once: true }))])
                  : img.decode()));
              const stageBox = stage.getBoundingClientRect();
              const visibleBox = (selector, container) => {
                const item = root.querySelector(selector);
                const rect = item.getBoundingClientRect();
                if (!rect.width || !rect.height || getComputedStyle(item).visibility !== "visible") {
                  report(selector + " is hidden");
                  return null;
                }
                if (!contains(container, rect)) report(selector + " extends outside its container");
                if (item.matches(".team-name, .score, .period, .clock")) {
                  const text = document.createRange();
                  text.selectNodeContents(item);
                  if (item.scrollWidth > item.clientWidth + 1 || !contains(container, text.getBoundingClientRect())) {
                    report(selector + " has clipped text");
                  }
                }
                return rect;
              };
              const checkOverlap = (items) => {
                for (const [index, [name, box]] of items.entries()) {
                  for (const [otherName, otherBox] of items.slice(index + 1)) {
                    if (box && otherBox && overlaps(box, otherBox)) report(name + " overlaps " + otherName);
                  }
                }
              };

              const frame = visibleBox(".frame", stageBox);
              if (!frame) continue;
              const insets = [
                ["left", frame.left - stageBox.left],
                ["bottom", stageBox.bottom - frame.bottom],
              ];
              for (const [edge, inset] of insets) {
                if (inset < minInset || inset > maxInset) {
                  report(`.frame ${edge} inset is ${inset.toFixed(1)}px (expected ${minInset}–${maxInset}px)`);
                }
              }

              const board = visibleBox(".board", frame);
              if (!board) continue;
              const selectors = [".period", ".clock"];
              if (theme !== "standard") {
                const scene = visibleBox(".season-art svg", board);
                if (scene && (large ? scene.width < board.width * .95 : scene.width > board.width / 5)) {
                  report("wrong artwork size for " + mode);
                }
                if (!large) selectors.push(".season-art");
              } else if (root.querySelector(".season-art svg")) {
                report("unexpected seasonal artwork on Standard");
              }
              for (const [side, team] of [[".own", teams[0]], [".opponent", teams[1]]]) {
                const name = side + " .team-name";
                selectors.push(name, side + " .score");
                if (team.logoUrl) selectors.push(side + " .team-logo");
                if (root.querySelector(name).textContent !== (large ? team.name : team.shortName)) {
                  report(name + " shows unexpected text");
                }
              }
              checkOverlap(selectors.map(selector => [selector, visibleBox(selector, board)]));

              if (withSponsor) {
                const sponsorBox = visibleBox(".sponsor", frame);
                checkOverlap([[".board", board], [".sponsor", sponsorBox]]);
                if (sponsorBox) {
                  checkOverlap([".sponsor-logo", ".sponsor-copy"].map(selector =>
                    [selector, visibleBox(selector, sponsorBox)]));
                }
              } else if (root.querySelector(".sponsor").getClientRects().length) {
                report("sponsor is visible without sponsor data");
              }
            }
            return errors;
          }, { width, height, withSponsor, mode, examples });
          assert.deepEqual(failures, [], `${engine.name()} ${width}x${height} ${mode} sponsor=${withSponsor}`);
        }
      }
    }
    for (const playerWidth of [320, 1280]) {
      const failures = await page.evaluate(async ({ playerWidth, examples }) => {
        const errors = [];
        const fallbackSponsor = examples.find(data => data.sponsor).sponsor;
        const contains = (outer, inner) => inner.width > 0 && inner.height > 0 &&
          inner.left >= outer.left - 1 && inner.right <= outer.right + 1 &&
          inner.top >= outer.top - 1 && inner.bottom <= outer.bottom + 1;
        const sameEdge = (a, b) => Math.abs(a - b) <= 1;

        for (const [i, el] of [...document.querySelectorAll("test-board")].entries()) {
          const stage = el.parentElement;
          stage.style.width = playerWidth * 0.14 + "px";
          stage.style.height = playerWidth * 0.86 * 9 / 16 + "px";
          const root = el.shadowRoot;
          const box = selector => root.querySelector(selector).getBoundingClientRect();
          for (const withSponsor of [false, true]) {
            const { theme, sponsor, clock } = examples[i];
            const report = message => errors.push(`${theme} sponsor=${withSponsor}: ${message}`);
            const { statusCode } = await el.updateAction({ data: {
              large: false, rail: true, clock,
              own: { ...examples[i].own, score: 108 }, opponent: { ...examples[i].opponent, score: 123 },
              sponsor: withSponsor ? sponsor ?? fallbackSponsor : null,
            } });
            if (statusCode !== 200) {
              report(`rail data rejected (${statusCode})`);
              continue;
            }
            const logo = root.querySelector(".sponsor-logo[src]");
            if (logo) await Promise.all([
              logo.decode(),
              logo.hidden && new Promise(resolve => logo.addEventListener("load", resolve, { once: true })),
            ]);

            const panel = stage.getBoundingClientRect();
            const frame = box(".frame");
            const board = box(".board");
            if (!["left", "top", "right", "bottom"].every(edge => sameEdge(frame[edge], panel[edge]))) {
              report("frame does not fill the panel");
            }
            if (!contains(frame, board) || !sameEdge(board.top, frame.top)) {
              report("board extends outside the frame or leaves a gap at the top");
            }
            const sponsorBox = box(".sponsor");
            if (withSponsor) {
              if (!el.sponsorRow || !contains(frame, sponsorBox) || !sameEdge(sponsorBox.bottom, frame.bottom)) {
                report("sponsor does not fit at the bottom of the frame");
              }
              if (!sameEdge(board.bottom, sponsorBox.top)) report("board does not fill the space above the sponsor");
            } else {
              if (sponsorBox.height || el.sponsorRow) report("sponsor is visible without sponsor data");
              if (!sameEdge(board.bottom, frame.bottom)) report("board does not fill the frame");
            }

            for (const [selector, expectedText] of [[".own .score", "108"], [".opponent .score", "123"], [".clock", clock]]) {
              const node = root.querySelector(selector);
              const text = document.createRange();
              text.selectNodeContents(node);
              const bounds = node.getBoundingClientRect();
              if (node.textContent !== expectedText || getComputedStyle(node).visibility !== "visible" ||
                  !contains(board, bounds) || node.scrollWidth > node.clientWidth + 1 ||
                  !contains(node.parentElement.getBoundingClientRect(), text.getBoundingClientRect())) {
                report(`${selector} does not show ${expectedText} within the board`);
              }
            }
          }
        }
        return errors;
      }, { playerWidth, examples });
      assert.deepEqual(failures, [], `${engine.name()} ${playerWidth}px player with right panel`);
    }
    console.log(engine.name(), THEMES.length, "themes OK");
  } finally {
    await browser.close();
  }
}
