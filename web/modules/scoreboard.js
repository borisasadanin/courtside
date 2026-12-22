// === The hall's scoreboard, drawn on the picture ===
//
// Teams, score, period and match clock, on or beside the picture, live and in
// replays. The figures come from the hall's own scoreboard by way of the
// video itself, and are shown at the picture they belong to
// (scoreboard-rules.js). Nothing is drawn for a match without them.
//
// It is hidden while something else has the <video>: sponsor clips and the
// highlights in a pause. iPhone Safari's own fullscreen shows only the
// <video>, so it is not seen there.

import { graphicPlayer, graphicData } from "./graphic-player.js";
import { graphicChoice } from "./graphic-catalog.js";
import { mediaUrl } from "./utils.js";
import { watchScoreboardSponsor } from "./scoreboard-sponsor.js";
import { CONFIG } from "./config.js";
import { dom, state } from "./state.js";
import { authHeaders } from "./auth.js";
import { isSponsorReelPlaying } from "./sponsors.js";
import { loadTeams, teamBadge, teamFor } from "./teams.js";
import { playlistFragments } from "./replay-markers.js";
import { clockText, matchTimeAt, pauseTimeAt, resultCards, scoreboardAt, segmentKey, spokenScoreboard } from "./scoreboard-rules.js";
import { cameraGraphicAt, liveGraphicDeadline } from "./ograf-camera-playback.js";

/** How often a live match asks for what is new; viewers are some 12 s behind. */
const POLL_MS = 4000;
/** And while nothing has come: most matches have no scoreboard. */
const IDLE_POLL_MS = 20_000;

/** What is open now: { url, live, records, next, teams, frags, el, … }, or null. */
let current = null;
let liveCommands = { matchId: null, deadline: null };

/** Start showing the scoreboard of a stream ({ stream }) or a replay ({ vod }). */
export function showScoreboard({ stream, vod }) {
  hideScoreboard();
  const s = {
    context: stream ? { stream } : { vod },
    live: Boolean(stream),
    url: stream
      ? `${CONFIG.API_URL}/api/streams/${encodeURIComponent(stream)}/scoreboard`
      : `${CONFIG.API_URL}/api/vod/${encodeURIComponent(vod)}/scoreboard`,
    records: new Map(),
    cards: new Set(),
    next: "",
    teams: null,
    frags: null,
    ui: null,
    timer: null,
    frame: null,
    drawnAt: null,
    reset: () => { s.drawnAt = null; s.key = null; },
  };
  current = s;
  for (const event of ["seeking", "emptied", "waiting"]) dom.video.addEventListener(event, s.reset);
  load(s);
}

export function hideScoreboard() {
  if (!current) return;
  clearTimeout(current.timer);
  cancelAnimationFrame(current.frame);
  for (const event of ["seeking", "emptied", "waiting"]) dom.video.removeEventListener(event, current.reset);
  current.graphic?.dispose();
  current.watcher?.dispose();
  current.resize?.disconnect();
  if (current.fit) dom.video.removeEventListener("resize", current.fit);
  current.ui?.layer.remove();
  dom.wrapper.classList.remove("has-scoreboard", "has-score-rail", "has-camera-graphics", "has-camera-pause");
  current = null;
}

export function usesCameraGraphics() {
  return current?.cameraMode === true;
}

/** Hold only a final picture with an explicit end event and a trusted score. */
export async function holdFinalScore() {
  const s = current;
  if (!s?.cameraMode || !s.ui || s.finalHeld || isSponsorReelPlaying()) return;
  if (s.live) await fetchRecords(s).catch(() => {});
  if (s !== current) return;
  const final = s.transitions?.find(e => e.type === "final" && e.matchId === s.matchId);
  if (!final) return;

  const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));
  const video = dom.video;
  const deadline = performance.now() + (s.live && !video.paused ? 30_000 : 0);
  let shown = null;
  do {
    const frags = fragments(s);
    if (frags?.length && !video.seeking) {
      const time = Math.min(video.currentTime, frags.at(-1).start + frags.at(-1).duration - 0.035);
      const at = matchTimeAt(frags, s.records, time);
      // A late viewer must reach the final picture. At the physical end of
      // playback the last frame can precede the recorded stop by a frame.
      const atFinal = at !== null && (at >= final.timeMs || (video.ended && final.timeMs - at <= 100));
      // A playing live viewer drains the completed DVR playlist before the hold.
      if (atFinal && (!s.live || video.paused || video.ended)) {
        shown = breakScoresOf(s, frags).get(final.id) ?? null;
        break;
      }
    }
    if (performance.now() >= deadline || video.ended || video.paused) break;
    await wait(75);
  } while (s === current && !isSponsorReelPlaying());
  if (!shown || s !== current || isSponsorReelPlaying()) return;

  s.finalHeld = true;
  const hold = { shown: { ...shown, clock: null, period: null }, type: "final", statusLabel: "SLUTRESULTAT" };
  const until = performance.now() + 10_000;
  video.pause();
  s.finalHold = hold;
  draw(s);
  do { await wait(Math.min(100, Math.max(0, until - performance.now()))); }
  while (s === current && !video.seeking && !isSponsorReelPlaying() && performance.now() < until);
  s.finalHold = null;
  if (s === current) draw(s);
}

// ============================
// The figures
// ============================

async function load(s) {
  try {
    if (!document.hidden || s.records.size === 0) await fetchRecords(s);
  } catch {
    // The match plays on; a live one asks again
  }
  if (s !== current || !s.live) return;
  s.timer = setTimeout(() => load(s), s.records.size > 0 ? POLL_MS : IDLE_POLL_MS);
}

async function fetchRecords(s) {
  const res = await fetch(s.live && s.next ? `${s.url}?after=${encodeURIComponent(s.next)}` : s.url, { headers: authHeaders() });
  if (!res.ok || s !== current) return;
  const answer = await res.json();
  if (s !== current) return;
  s.next = answer.next ?? "";
  s.matchId = answer.matchId ?? null;
  s.cameraMode = CONFIG.OGRAF_ENABLED && answer.graphics?.cameraControlled === true && Boolean(s.matchId);
  dom.wrapper.classList.toggle("has-camera-graphics", s.cameraMode);
  if (Array.isArray(answer.events)) {
    s.commands = answer.events.filter(e => e.type === "close" || e.type === "show-panel" || e.type === "show-scoreboard");
    s.transitions = answer.events.filter(e => e.type !== "final" || e.reason === "confirmed")
      .map(e => ({ ...e, timeMs: e.matchTimeMs }));
  }
  for (const [recording, records] of Object.entries(answer.recordings ?? {})) {
    for (const record of records) s.records.set(`${recording}/${record.file}`, record);
  }
  s.frameReadings = null;
  s.breakFrames = null;
  s.pauseFragments = null;
  if (CONFIG.OGRAF_ENABLED) {
    for (const [recording, files] of Object.entries(answer.cards ?? {})) {
      for (const file of files) s.cards.add(recording + "/" + file);
    }
    s.periodCard = answer.graphics?.periodCard === true;
    s.cardPlaylist = null;
  }
  if (s.records.size === 0) return;
  if (!state.hls) await fetchFragments(s);
  if (s !== current || s.ui) return;
  await loadTeams();
  if (s !== current || s.ui) return;
  s.teams = {
    own: teamFor(answer.teams?.own || "Hemma"),
    opponent: teamFor(answer.teams?.opponent || "Borta"),
  };
  s.ui = build(s.teams);
  const { layer, bug } = s.ui;
  dom.video.after(layer);
  dom.wrapper.classList.add("has-scoreboard");
  // Follow the picture inside object-fit:contain, including portrait fullscreen.
  s.fit = () => {
    const { videoWidth, videoHeight, clientWidth, clientHeight } = dom.video;
    if (videoWidth && videoHeight && clientWidth && clientHeight) {
      const scale = Math.min(clientWidth / videoWidth, clientHeight / videoHeight);
      layer.style.width = s.railVisible ? "" : videoWidth * scale + "px";
      layer.style.height = videoHeight * scale + "px";
    }
    // In portrait fullscreen the controls may sit entirely below the picture.
    const overlap = layer.getBoundingClientRect().bottom - dom.controls.getBoundingClientRect().top;
    layer.style.setProperty("--controls-overlap", Math.max(0, Math.ceil(overlap)) + "px");
  };
  dom.video.addEventListener("resize", s.fit);
  if (typeof ResizeObserver !== "undefined") {
    s.resize = new ResizeObserver(s.fit);
    s.resize.observe(dom.video);
    s.resize.observe(dom.controls);
  }
  s.fit();
  if (CONFIG.OGRAF_ENABLED) {
    const withLogo = (team) => ({ ...team, logoUrl: mediaUrl(team.logoUrl) });
    s.pair = { own: withLogo(s.teams.own), opponent: withLogo(s.teams.opponent) };
    s.right = answer.graphics?.layout === "right";
    s.theme = graphicChoice({ theme: answer.graphics?.theme }).theme;
    s.watcher = watchScoreboardSponsor(s.context, sponsor => { s.sponsor = sponsor; });
    s.graphic = graphicPlayer(layer, answer.graphics, (visible, data) => {
      // Reserve space only once OGraf has actually drawn the panel. A missing
      // score, a failed package or a large card gives the picture its width back.
      const rail = visible && data.rail;
      if (rail !== s.railVisible) {
        s.railVisible = rail;
        dom.wrapper.classList.toggle("has-score-rail", rail);
        s.fit();
      }
      s.rendered = visible;
      bug.hidden = visible || !s.shown;
    }, () => {
      s.watcher.dispose();
      s.watcher = null;
      s.graphic = null;
    });
  }
  tick(s);
}

/** Safari's own HLS does not say which segment is playing: the playlist does. */
async function fetchFragments(s) {
  const url = state.currentStreamUrl;
  if (!url) return;
  const res = await fetch(url, { headers: authHeaders() });
  if (res.ok && s === current) s.frags = playlistFragments(await res.text());
}

/** The fragments as the player has placed them. hls.js moves their starts as it loads them. */
function fragments(s) {
  const { hls } = state;
  if (!hls) return s.frags;
  const level = hls.levels?.[hls.currentLevel >= 0 ? hls.currentLevel : hls.loadLevel];
  return level?.details ? withUris(level.details.fragments) : null;
}

/** The same list as long as hls.js has the same one: only the address is worked out here. */
let named = { of: null, length: 0, list: [] };
function withUris(list) {
  if (named.of !== list || named.length !== list.length) {
    named = {
      of: list,
      length: list.length,
      list: list.map((f) => {
        const uri = segmentKey(f.relurl ?? f.url);
        return { uri, get start() { return f.start; }, get duration() { return f.duration; } };
      }),
    };
  }
  return named.list;
}

// ============================
// On the picture
// ============================

function tick(s) {
  if (s !== current) return;
  s.frame = requestAnimationFrame(() => tick(s));
  draw(s);
}

/** Whether the <video> has the match itself, and not clips from it or a sponsor's. */
function showsMatch() {
  if (isSponsorReelPlaying() || state.isPlayingHighlights) return false;
  return state.isVodMode || state.currentStatus === "live";
}

function cameraReading(s, frags, time, matchMs) {
  const score = scoreboardAt(frags, s.records, time);
  return { ...score, matchId: s.matchId, timeMs: matchMs, synced: Boolean(score?.clock) };
}

function breakScoresOf(s, frags) {
  if (s.breakFrames?.frags === frags) return s.breakFrames.scores;
  const events = s.transitions?.filter(e => ["pause", "timeout", "final"].includes(e.type)) ?? [];
  const positions = new Map();
  for (const fragment of events.length ? frags : []) {
    const anchors = s.records.get(segmentKey(fragment.uri))?.matchAnchors;
    if (!Array.isArray(anchors)) continue;
    for (const anchor of anchors) {
      if (!Array.isArray(anchor)) continue;
      const [at, matchMs] = anchor;
      if (!Number.isFinite(at) || !Number.isSafeInteger(matchMs)) continue;
      for (const event of events) {
        if (event.timeMs - matchMs < 0 || event.timeMs - matchMs > 2000) continue;
        const best = positions.get(event.id);
        if (!best || matchMs > best.matchMs) positions.set(event.id, { matchMs, at: fragment.start + at });
      }
    }
  }
  const scores = new Map();
  for (const [id, { at }] of positions) {
    const score = scoreboardAt(frags, s.records, at);
    if (Number.isInteger(score?.own) && Number.isInteger(score?.opponent)) scores.set(id, { own: score.own, opponent: score.opponent });
  }
  s.breakFrames = { frags, scores };
  return scores;
}

function cameraFrame(s, frags, time) {
  if (!frags?.length) return {};
  const matchMs = matchTimeAt(frags, s.records, time) ?? pauseTimeAt(frags, s.records, time, s.transitions, s.matchId);
  if (matchMs === null) return {};
  s.lastMatchMs = matchMs;
  const bucket = Math.floor(time * 5);
  if (s.frameReadings?.bucket !== bucket || s.frameReadings.frags !== frags) {
    const readings = [];
    // Rebuild from the same pictures after a seek and at late join.
    for (let i = 16; i >= 0; i--) {
      const at = (bucket - i) / 5;
      const atMs = matchTimeAt(frags, s.records, at);
      if (atMs !== null) readings.push(cameraReading(s, frags, at, atMs));
    }
    s.frameReadings = { bucket, frags, readings };
  }
  const latest = cameraReading(s, frags, time, matchMs);
  const input = { matchId: s.matchId, timeMs: matchMs, readings: [...s.frameReadings.readings, latest],
    commands: s.commands, events: [...(s.transitions ?? []), ...(s.reelInterruptions ?? [])], breakScores: breakScoresOf(s, frags) };
  let selected = cameraGraphicAt(input);
  if (selected?.type === "final") return {};
  if (selected?.command && s.live) {
    if (liveCommands.matchId !== s.matchId) liveCommands = { matchId: s.matchId, deadline: null };
    const deadline = liveGraphicDeadline(liveCommands.deadline, selected.command, matchMs, performance.now());
    liveCommands.deadline = deadline.state;
    if (!deadline.visible) selected = cameraGraphicAt({ ...input, commands: [] });
  }
  let shown = selected?.score ? { period: null, clock: null, ...selected.score } : null;
  if (selected?.command && Number.isInteger(latest.own) && Number.isInteger(latest.opponent)) shown = latest;
  if (!shown || selected.type === "final") return {};
  return { shown, type: selected.type, statusLabel: ({ pause: "PAUS", timeout: "TIMEOUT", final: "SLUTRESULTAT" })[selected.type] ?? "" };
}

function livePauseFrame(s) {
  const transition = s.transitions?.filter(e => ["pause", "timeout", "resume", "final"].includes(e.type))
    .reduce((latest, event) => !latest || event.timeMs >= latest.timeMs ? event : latest, null);
  if (!transition || !["pause", "timeout"].includes(transition.type)) return {};
  // Late viewers may have only the completed part's sidecars. Give each
  // segment an independent slot to read the original anchored score.
  if (!s.pauseFragments) {
    let next = 0;
    s.pauseFragments = Array.from(s.records, ([uri, record]) => {
      const fragment = { uri, start: next, duration: Math.max(0, record.last) + 0.25 };
      next += fragment.duration;
      return fragment;
    });
  }
  const score = breakScoresOf(s, s.pauseFragments).get(transition.id);
  if (!score) return {};
  return { type: transition.type, shown: { ...score, period: null, clock: null },
    statusLabel: transition.type === "pause" ? "PAUS" : "TIMEOUT" };
}

function draw(s) {
  const { ui } = s;
  const match = showsMatch();
  const ad = isSponsorReelPlaying();
  if (s.cameraMode && ad && !s.wasInReel && Number.isSafeInteger(s.lastMatchMs)) {
    // Sponsor playback temporarily takes over the same video element. Use
    // the last match frame, never the clip's playback time, as interruption.
    const event = { matchId: s.matchId, timeMs: s.lastMatchMs };
    s.reelInterruptions ??= [];
    s.reelInterruptions.push({ ...event, type: "ad-start" }, { ...event, type: "ad-end" });
  }
  s.wasInReel = ad;
  // Freeze only the artwork. The score still follows seeks while paused.
  if (s.graphic) {
    const frozen = dom.video.paused || dom.video.seeking || dom.video.readyState < 3;
    if (s.frozen !== frozen) {
      ui.layer.style.setProperty("--graphic-play-state", frozen ? "paused" : "running");
      s.frozen = frozen;
    }
  }
  // While seeking, the time is the new place's but the picture still the old one's
  if (match && dom.video.seeking) return;
  const time = dom.video.currentTime || 0;
  const frags = match ? fragments(s) : null;
  let camera = null;
  if (s.cameraMode) {
    if (ad || state.isPlayingHighlights) camera = {};
    else if (s.finalHold) camera = s.finalHold;
    else if (s.live && state.currentStatus === "paused") camera = livePauseFrame(s);
    else camera = cameraFrame(s, frags, time);
  }
  const shown = camera ? camera.shown ?? null : frags?.length ? scoreboardAt(frags, s.records, time) : null;
  dom.wrapper.classList.toggle("has-camera-pause", Boolean(shown) && s.live && state.currentStatus === "paused");
  // Only a point scored while it played lights up, not one that was jumped past
  const played = s.drawnAt !== null && !dom.video.paused && time > s.drawnAt && time - s.drawnAt < 0.5;
  s.drawnAt = time;
  s.shown = shown;
  if (s.graphic && s.sponsor) s.watcher.setRow(shown ? s.graphic.sponsorRow : null);
  const useCards = !s.cameraMode && s.graphic && (s.periodCard || s.cards.size > 0);
  if (useCards && frags && s.cardPlaylist !== frags) {
    s.cardAt = resultCards(frags, s.records, s.cards, s.periodCard);
    s.cardPlaylist = frags;
  }
  const large = camera ? camera.type === "scoreboard" || camera.type === "final" : Boolean(useCards && shown && s.cardAt(time, shown));
  const rail = camera ? ["panel", "pause", "timeout"].includes(camera.type) : s.right && !large;
  const status = camera?.statusLabel ?? "";
  const key = shown ? [large, rail, status, shown.own, shown.opponent, shown.period, shown.clock && clockText(shown.clock)].join("|") : "";
  if (s.key === key && s.lastSponsor === s.sponsor) return;
  const animate = !!s.key && played;
  s.key = key;
  s.lastSponsor = s.sponsor;
  ui.bug.hidden = !!s.rendered || !shown;
  if (s.graphic) {
    const data = shown ? { ...graphicData(s.pair, shown, s.theme, s.sponsor ?? null, animate, large, rail), statusLabel: status } : null;
    s.graphic.show(data, isSponsorReelPlaying() || state.isPlayingHighlights);
  }
  if (!shown) {
    ui.own.value = ui.opponent.value = undefined;
    return;
  }
  drawScore(ui.own, shown.own, animate);
  drawScore(ui.opponent, shown.opponent, animate);
  setText(ui.period, shown.period === null ? "" : `P${shown.period}`);
  setText(ui.clock, status || (shown.clock ? clockText(shown.clock) : ""));
  ui.clock.classList.toggle("is-seconds", Boolean(shown.clock?.seconds));
  ui.time.hidden = !status && shown.period === null && !shown.clock;
  const spoken = [status, spokenScoreboard(shown, { own: s.teams.own.name, opponent: s.teams.opponent.name })].filter(Boolean).join(", ");
  if (ui.spoken !== spoken) ui.bug.setAttribute("aria-label", (ui.spoken = spoken));
}

function setText(el, text) {
  if (el.textContent !== text) el.textContent = text;
}

/** A point makes the figure light up for a moment; a seek or a correction does not. */
function drawScore(side, value, played) {
  if (side.value === value) return;
  const up = typeof side.value === "number" && value !== null && value > side.value && value - side.value <= 3 && played;
  side.value = value;
  setText(side.score, value === null ? "–" : String(value));
  side.score.classList.remove("is-new");
  if (!up) return;
  void side.score.offsetWidth; // start over when two points come close together
  side.score.classList.add("is-new");
}

function build(teams) {
  const layer = document.createElement("div");
  layer.className = "scorebug-layer";
  const bug = document.createElement("div");
  bug.className = "scorebug";
  bug.hidden = true;
  bug.setAttribute("role", "img");
  layer.append(bug);

  const part = (className, parent = bug) => {
    const el = document.createElement("span");
    el.className = className;
    parent.append(el);
    return el;
  };
  const side = (team) => {
    const el = part("scorebug-team");
    el.style.setProperty("--team", team.color);
    if (team.logoUrl) {
      const logo = teamBadge(team, { size: "sm" });
      logo.querySelector("img").loading = "eager";
      logo.querySelector("img").addEventListener("error", () => logo.remove(), { once: true });
      el.append(logo);
    }
    part("scorebug-name", el).textContent = team.shortName;
    return { score: part("scorebug-score", el), value: undefined };
  };

  const own = side(teams.own);
  const opponent = side(teams.opponent);
  const time = part("scorebug-time");
  return { layer, bug, own, opponent, time, period: part("scorebug-period", time), clock: part("scorebug-clock", time), spoken: "" };
}
