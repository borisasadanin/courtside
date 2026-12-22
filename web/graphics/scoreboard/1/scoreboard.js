import style from "./style.js";
import { seasonArt } from "./season-art.js";

const themes = ["standard", "christmas", "newyear", "easter", "valentine", "spring", "summer", "autumn", "halloween"];
const variants = ["classic", "premium"];
const colorPattern = /^#[0-9a-f]{6}$/i;
const string = (value) => typeof value === "string";
const integer = (value) => Number.isSafeInteger(value) && value >= 0;
const hexadecimal = (value) => string(value) && colorPattern.test(value);
const boolean = (value) => typeof value === "boolean";
const nullable = (test) => (value) => value === null || test(value);
const teamFields = {
  name: string, shortName: string, color: hexadecimal,
  logoUrl: nullable(string), score: nullable(integer),
};
const sponsorFields = {
  id: string, name: string, logoUrl: nullable(string), accent: nullable(hexadecimal),
  variant: (value) => variants.includes(value),
};
const emptyTeam = { name: "", shortName: "", color: "#5c718c", logoUrl: null, score: null };
const emptyState = {
  own: emptyTeam, opponent: emptyTeam, period: null, clock: null,
  seconds: false, spoken: "", statusLabel: "", theme: "standard", sponsor: null, animate: false, large: false, rail: false,
};

const template = `
  <style>${style}</style>
  <div class="scoreboard" hidden>
    <div class="frame">
      <div class="board" role="img">
        <div class="season-art" aria-hidden="true"></div>
        <div class="team own" aria-hidden="true">
          <img class="team-logo" referrerpolicy="no-referrer" alt="" hidden>
          <span class="team-name"><span class="short-label"></span><span class="rail-label"></span></span>
          <span class="score"></span>
        </div>
        <div class="team opponent" aria-hidden="true">
          <img class="team-logo" referrerpolicy="no-referrer" alt="" hidden>
          <span class="team-name"><span class="short-label"></span><span class="rail-label"></span></span>
          <span class="score"></span>
        </div>
        <div class="time" aria-hidden="true">
          <span class="period"><span class="short-label"></span><span class="rail-label"></span></span>
          <span class="clock"></span>
        </div>
      </div>
      <div class="sponsor" hidden>
        <img class="sponsor-logo" referrerpolicy="no-referrer" alt="" hidden>
        <span class="sponsor-copy">
          <span class="sponsor-byline">Resultatet presenteras av</span>
          <strong class="sponsor-name"></strong>
        </span>
      </div>
    </div>
  </div>
`;

function object(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function fieldsMatch(value, fields) {
  return object(value) && Object.entries(value).every(([field, entry]) =>
    Object.prototype.hasOwnProperty.call(fields, field) && fields[field](entry));
}

const dataFields = {
  own: (value) => fieldsMatch(value, teamFields),
  opponent: (value) => fieldsMatch(value, teamFields),
  period: nullable(integer),
  clock: nullable(string),
  seconds: boolean,
  spoken: string,
  statusLabel: (value) => ["", "PAUS", "TIMEOUT", "SLUTRESULTAT"].includes(value),
  theme: string,
  sponsor: (value) => value === null ||
    (fieldsMatch(value, sponsorFields) && Object.keys(sponsorFields).every((key) => key in value)),
  animate: boolean,
  large: boolean,
  rail: boolean,
};

function mergeData(current, data) {
  const next = { ...current, ...data };
  if (data.own) next.own = { ...current.own, ...data.own };
  if (data.opponent) next.opponent = { ...current.opponent, ...data.opponent };
  if (data.sponsor) next.sponsor = { ...data.sponsor };
  if (!themes.includes(next.theme)) next.theme = "standard";
  return next;
}

function setText(node, value, fit = false) {
  if (node.textContent === value) return;
  node.textContent = value;
  if (fit) node.style.setProperty("--label-length", String(value.length || 1));
}

function logoSource(value) {
  if (!value) return "";
  try {
    const base = value.startsWith("./") ? import.meta.url : document.baseURI;
    const url = new URL(value, base);
    return ["https:", "http:", "blob:", "file:"].includes(url.protocol) ? url.href : "";
  } catch {
    return "";
  }
}

function setLogo(image, source) {
  if (source === (image.getAttribute("src") || "")) return;
  image.hidden = true;
  if (!source) {
    image.removeAttribute("src");
    return;
  }
  image.src = source;
  if (image.complete && image.currentSrc === source && image.naturalWidth > 0) image.hidden = false;
}

function watchLogo(image, changed = () => {}) {
  const refresh = () => {
    image.hidden = image.naturalWidth === 0;
    changed();
  };
  image.addEventListener("load", refresh);
  image.addEventListener("error", refresh);
}

function teamNodes(root, side) {
  const group = root.querySelector(side);
  const logo = group.querySelector(".team-logo");
  watchLogo(logo);
  return {
    group, logo, name: group.querySelector(".short-label"),
    railName: group.querySelector(".rail-label"), score: group.querySelector(".score"),
  };
}

function renderTeam(nodes, team, oldTeam, fallback, animate, large, rail) {
  const name = team.name.trim();
  const shortName = team.shortName.trim();
  const full = name || shortName || fallback;
  setText(nodes.name, large ? full : shortName || full, true);
  setText(nodes.railName, rail ? full : "", true);
  if (team !== oldTeam) {
    nodes.group.style.setProperty("--team-color", team.color);
    setLogo(nodes.logo, logoSource(team.logoUrl));
  }
  if (!oldTeam || team.score !== oldTeam.score) {
    setText(nodes.score, team.score === null ? "–" : String(team.score), true);
    nodes.score.classList.remove("is-new");
    const before = oldTeam?.score;
    if (animate && typeof before === "number" && team.score > before && team.score - before <= 3) {
      void nodes.score.offsetWidth;
      nodes.score.classList.add("is-new");
    }
  }
}

export default class CourtsideScoreboard extends HTMLElement {
  #data = null;
  #step;
  #ui = null;

  constructor() {
    super();
    this.attachShadow({ mode: "open" });
  }

  async load({ data = {}, renderType } = {}) {
    if (!fieldsMatch(data, dataFields)) return { statusCode: 400, statusMessage: "Invalid scoreboard data" };
    if (renderType === "non-realtime") return { statusCode: 400, statusMessage: "Realtime only" };
    this.#step = undefined;
    this.#data = mergeData(emptyState, data);
    this.shadowRoot.innerHTML = template;
    const root = this.shadowRoot;
    const ui = {
      scoreboard: root.querySelector(".scoreboard"),
      board: root.querySelector(".board"),
      art: root.querySelector(".season-art"),
      own: teamNodes(root, ".own"),
      opponent: teamNodes(root, ".opponent"),
      time: root.querySelector(".time"),
      period: root.querySelector(".period"),
      periodLabel: root.querySelector(".period .short-label"),
      railPeriod: root.querySelector(".period .rail-label"),
      clock: root.querySelector(".clock"),
      sponsor: root.querySelector(".sponsor"),
      sponsorLogo: root.querySelector(".sponsor-logo"),
      sponsorName: root.querySelector(".sponsor-name"),
    };
    this.#ui = ui;
    watchLogo(ui.sponsorLogo, () => this.#showSponsor());
    this.#render(null, false);
    return { statusCode: 200 };
  }

  async playAction({ goto, delta = 1, skipAnimation = false } = {}) {
    if (!this.#ui) return { statusCode: 409, currentStep: undefined };
    const target = goto ?? ((this.#step ?? -1) + delta);
    if (!Number.isInteger(target)) return { statusCode: 400, currentStep: this.#step };
    this.#setPlaying(target === 0, skipAnimation);
    if (skipAnimation) this.#stopEffects();
    return { statusCode: 200, currentStep: this.#step };
  }

  async stopAction() {
    this.#setPlaying(false);
    return { statusCode: 200 };
  }

  async updateAction({ data = {}, skipAnimation = false } = {}) {
    if (!this.#ui) return { statusCode: 409 };
    if (!fieldsMatch(data, dataFields)) return { statusCode: 400, statusMessage: "Invalid scoreboard data" };
    const previous = this.#data;
    this.#data = mergeData(previous, data);
    const animate = this.#step === 0 && this.#data.animate && !skipAnimation;
    if (!animate) this.#stopEffects();
    this.#render(previous, animate);
    if (previous.large !== this.#data.large || previous.theme !== this.#data.theme) {
      this.#ui.scoreboard.classList.toggle("in-motion", this.#step === 0 && this.#data.large && !skipAnimation);
    }
    return { statusCode: 200 };
  }

  async customAction() {
    return { statusCode: 404 };
  }

  async dispose() {
    this.#ui = null;
    this.#data = null;
    this.#step = undefined;
    this.shadowRoot.replaceChildren();
    this.removeAttribute("data-rail");
    return { statusCode: 200 };
  }

  get sponsorRow() {
    const row = this.#ui?.sponsor;
    return row && this.#step === 0 && !row.hidden &&
      row.getClientRects().length && getComputedStyle(row).visibility === "visible" ? row : null;
  }

  #setPlaying(playing, skipAnimation = false) {
    this.#step = playing ? 0 : undefined;
    if (!this.#ui) return;
    this.#ui.scoreboard.hidden = !playing;
    this.#ui.scoreboard.classList.toggle("in-motion", playing && this.#data.large && !skipAnimation);
    if (!playing) this.#stopEffects();
  }

  #stopEffects() {
    this.#ui.own.score.classList.remove("is-new");
    this.#ui.opponent.score.classList.remove("is-new");
  }

  #showSponsor() {
    if (!this.#ui) return;
    const sponsor = this.#data.sponsor;
    this.#ui.sponsor.hidden = !sponsor?.name.trim() ||
      (sponsor.logoUrl !== null && this.#ui.sponsorLogo.hidden);
  }

  #render(previous, animate) {
    const ui = this.#ui;
    const data = this.#data;
    if (previous?.theme !== data.theme || previous?.large !== data.large) {
      ui.scoreboard.dataset.theme = data.theme;
      ui.art.innerHTML = seasonArt(data.theme, data.large);
    }
    if (previous?.large !== data.large) ui.scoreboard.dataset.large = String(data.large);
    const rail = data.rail && !data.large;
    if (previous?.rail !== data.rail || previous?.large !== data.large) {
      this.toggleAttribute("data-rail", rail);
      if (rail) ui.scoreboard.dataset.rail = "true";
      else delete ui.scoreboard.dataset.rail;
    }
    ui.scoreboard.classList.toggle("long-names", data.large && Math.max(data.own.name.length, data.opponent.name.length) > 32);
    renderTeam(ui.own, data.own, previous?.own, "Hem", animate, data.large, rail);
    renderTeam(ui.opponent, data.opponent, previous?.opponent, "Bor", animate, data.large, rail);
    const period = data.statusLabel || (data.period === null ? "" : data.large ? `Period ${data.period}` : `P${data.period}`);
    setText(ui.periodLabel, period, true);
    setText(ui.railPeriod, rail && period ? (data.statusLabel || `Period ${data.period}`) : "", true);
    ui.period.hidden = !period;
    setText(ui.clock, data.statusLabel ? "" : data.clock ?? "", true);
    ui.clock.hidden = !!data.statusLabel || !data.clock;
    ui.clock.classList.toggle("seconds", data.seconds);
    ui.time.hidden = !period && !data.clock;
    if (!previous || previous.spoken !== data.spoken || previous.statusLabel !== data.statusLabel) {
      ui.board.setAttribute("aria-label", [data.statusLabel, data.spoken || "Matchställning"].filter(Boolean).join(": "));
    }
    if (!previous || previous.sponsor !== data.sponsor) {
      const sponsor = data.sponsor;
      ui.sponsor.dataset.variant = sponsor?.variant ?? "classic";
      ui.sponsor.style.setProperty("--sponsor-accent", sponsor?.accent ?? "");
      setText(ui.sponsorName, sponsor?.name ?? "", true);
      setLogo(ui.sponsorLogo, logoSource(sponsor?.logoUrl));
      this.#showSponsor();
    }
  }
}
