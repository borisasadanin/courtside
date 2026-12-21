import { getTeams, teamFor } from "./teams.js";
import { mediaUrl } from "./utils.js";
import { graphicPlayer, graphicData } from "./graphic-player.js";
import { graphicChoice } from "./graphic-catalog.js";

function graphicTeam(team) {
  return { ...team, logoUrl: mediaUrl(team.logoUrl) };
}

// A local snapshot only. Never opens a stream or subscribes to sponsor events.
export function mountGraphicPreview(container, { theme, sponsor = null, teams, version, large = false, rail = false } = {}) {
  const showRail = rail && !large;
  const stage = document.createElement("div");
  stage.className = "graphic-preview";
  stage.classList.toggle("graphic-preview-right", showRail);
  container.replaceChildren(stage);
  const registry = getTeams();
  const pair = {
    own: graphicTeam(teams?.own ?? registry.find(t => t.own) ?? teamFor("Hemma")),
    opponent: graphicTeam(teams?.opponent ?? registry.find(t => !t.own) ?? teamFor("Borta")),
  };
  const example = { own: 102, opponent: 98, period: 4, clock: { hundredths: 980, seconds: true } };
  const player = graphicPlayer(stage, { version }, () => {}, () => {
    stage.textContent = "Förhandsvisningen kunde inte laddas.";
  });
  player.show(graphicData(pair, example, graphicChoice({ theme }).theme, sponsor, false, large, showRail));
  return () => { player.dispose(); stage.remove(); };
}
