// Only local, versioned packages from the build catalogue may run in the player.
import { graphicChoice } from "./graphic-catalog.js";
import { clockText, spokenScoreboard } from "./scoreboard-rules.js";

export function graphicData(teams, shown, theme, sponsor, animate, large = false, rail = false) {
  const side = (team, score) => ({
    name: team.name, shortName: team.shortName, color: team.color, logoUrl: team.logoUrl || null, score,
  });
  return {
    own: side(teams.own, shown.own),
    opponent: side(teams.opponent, shown.opponent),
    period: shown.period,
    clock: shown.clock ? clockText(shown.clock) : null,
    seconds: !!shown.clock?.seconds,
    spoken: spokenScoreboard(shown, { own: teams.own.name, opponent: teams.opponent.name }),
    theme, sponsor, animate, large, rail,
  };
}

async function createElement(version) {
  const tag = "courtside-scoreboard-" + version;
  if (!customElements.get(tag)) {
    const path = "/graphics/scoreboard/" + version + "/";
    const response = await fetch(path + "scoreboard.ograf.json", { redirect: "error" });
    if (!response.ok) throw new Error("Grafikpaketet saknas");
    const manifest = await response.json();
    if (!["scoreboard.js", "./scoreboard.js"].includes(manifest.main) ||
        !manifest.supportsRealTime || manifest.$schema !== "https://ograf.ebu.io/v1/specification/json-schemas/graphics/schema.json") {
      throw new Error("Ogiltigt grafikpaket");
    }
    const module = await import(/* @vite-ignore */ path + "scoreboard.js");
    if (!customElements.get(tag)) customElements.define(tag, module.default);
  }
  return document.createElement(tag);
}

async function withTimeout(action, ms) {
  let timer;
  try {
    const result = await Promise.race([
      action,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Grafiken svarar inte")), ms); }),
    ]);
    return result;
  } finally {
    clearTimeout(timer);
  }
}

async function checked(action, ms) {
  const result = await withTimeout(action, ms);
  if (result && !(result.statusCode >= 200 && result.statusCode < 300)) throw new Error("Grafikfel");
}

// Each session has its own component. Serialise actions, retaining only the newest
// snapshot if the clock changes while an action is pending.
export function graphicPlayer(layer, choice, onVisible, onFailure) {
  let element, latest, playing = false, busy = false, closed = false;
  let revision = 0;
  let previous = null;
  let movement = null;
  let instant = false;
  const animate = (data, entering) => {
    if (!choice?.cameraControlled || instant || !element.animate || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const translated = data.rail ? `translateY(${entering ? "-100%" : "100%"})` : "none";
    const hidden = { opacity: 0, transform: translated };
    const shown = { opacity: 1, transform: "none" };
    const effect = element.animate(entering ? [hidden, shown] : [shown, hidden], {
      duration: 150, easing: entering ? "ease-out" : "ease-in", fill: "both",
    });
    movement = effect;
    return effect.finished.catch(() => {}).finally(() => {
      effect.cancel();
      if (movement === effect) movement = null;
    });
  };
  function dispose() {
    if (closed) return;
    closed = true;
    movement?.cancel();
    element?.remove();
    if (element) Promise.resolve().then(() => element.dispose({})).catch(() => {});
    onVisible(false);
  }
  async function flush() {
    if (busy || closed || (!element && !latest)) return;
    busy = true;
    try {
      if (!element) {
        const { version } = graphicChoice(choice);
        const node = await withTimeout(createElement(version), 3000);
        if (closed || !latest) return;
        element = node;
        element.style.visibility = "hidden";
        layer.append(element);
        const resolution = { width: layer.clientWidth, height: layer.clientHeight };
        await checked(element.load({ data: latest, renderType: "realtime", renderCharacteristics: { resolution } }), 3000);
      }
      while (!closed) {
        const before = revision;
        const data = latest;
        const switchFormat = playing && data && (data.rail !== previous?.rail || data.large !== previous?.large);
        if (playing && previous && (!data || switchFormat)) {
          const effect = animate(previous, false);
          if (effect) await effect;
          if (closed) return;
        }
        if (!data) {
          if (playing) await checked(element.stopAction({ skipAnimation: true }), 500);
          playing = false;
        } else {
          await checked(element.updateAction({ data, skipAnimation: !data.large && !data.animate }), 500);
          if (closed) return;
          if (!playing && latest) {
            await checked(element.playAction({ goto: 0, skipAnimation: !data.large }), 500);
            playing = true;
          }
        }
        if (closed) return;
        if (before === revision) {
          element.style.visibility = playing ? "" : "hidden";
          onVisible(playing, data);
          if (playing && (!previous || switchFormat)) animate(data, true);
          previous = data;
          break;
        }
      }
    } catch (error) {
      if (!closed) {
        dispose();
        onFailure(error);
      }
    } finally {
      busy = false;
    }
  }
  return {
    show(data, immediate = false) {
      if (closed) return;
      latest = data;
      instant = immediate;
      revision++;
      if (!data && (instant || !choice?.cameraControlled)) {
        movement?.cancel();
        if (element) element.style.visibility = "hidden";
        onVisible(false);
      }
      flush();
    },
    get sponsorRow() { return !closed && playing && latest ? element?.sponsorRow : null; },
    dispose,
  };
}
