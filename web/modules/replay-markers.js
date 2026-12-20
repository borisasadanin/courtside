// === Replay markers module ===
// Highlight, period, timeout and gap markers on a replay's progress bar, and
// the P1 · P2 · ★ row under the player for jumping by touch or keyboard
// (ABL-046). Where picture is missing, a sign in the player says so for a few
// seconds when playback passes the place (#270).

import { CONFIG } from "./config.js";
import { dom } from "./state.js";
import { authHeaders } from "./auth.js";
import { fetchClipsForStream } from "./highlights.js";
import { escapeHtml, formatTime, mediaUrl } from "./utils.js";
import { isSponsorReelPlaying } from "./sponsors.js";
import { pauseSpans, periodBreakSpans as breakSpans } from "./replay-sponsor-rules.js";
import { fileName, recordingIdsOf, filmFragments, clipStart, gapSpans, gapText, passed } from "./replay-film.js";

/** How long the sign about missing picture stays up. */
const GAP_SIGN_MS = 6000;
/** A jump to a gap lands this long before it, so the sign shows as it is passed. */
const GAP_LEAD_S = 3;

const STAR_SVG =
  `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">` +
  `<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>` +
  `</svg>`;

/** A broken line: something is missing here. */
const GAP_SVG =
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" aria-hidden="true">` +
  `<path d="M1 12h5M18 12h5M11 4 7 20M17 4l-4 16"/>` +
  `</svg>`;

/** Bumped on every open and close, so a slow load cannot draw on another replay. */
let generation = 0;
/** What the open replay knows: pause types, gaps and clips from the API, fragments from the playlist. */
let current = null;

// ============================
// Loading
// ============================

/** Start loading markers for a replay. The fragments arrive separately, from the player. */
export function loadReplayMarkers(vodId) {
  clearReplayMarkers();
  const gen = generation;
  current = { vodId, first: null, pauses: [], pausesLoaded: false, gaps: [], clips: [], frags: null, duration: 0 };

  fetch(`${CONFIG.API_URL}/api/vod/${encodeURIComponent(vodId)}`, { headers: authHeaders() })
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null)
    .then((vod) => {
      if (gen !== generation) return;
      // The film's recordings, or just this one without an answer (#266)
      const recordings = recordingIdsOf(vod ?? { id: vodId });
      loadClips(recordings, gen);
      current.first = recordings[0];
      current.gaps = Array.isArray(vod?.gaps) ? vod.gaps : [];
      current.pauses = Array.isArray(vod?.pauses) ? vod.pauses : [];
      // Without them, a timeout would count as a period break (#169)
      current.pausesLoaded = Boolean(vod);
      render();
    });
}

/** The highlights of every recording in the film. */
async function loadClips(recordings, gen) {
  const clips = await fetchClipsForStream(recordings);
  if (gen !== generation) return;
  current.clips = clips;
  render();
  // Clips made before ABL-046 do not say where they start, but their own
  // playlist does: its first segment is a segment of the recording.
  const older = clips.filter((c) => !c.startSegment && c.hlsUrl);
  if (older.length === 0) return;
  await Promise.all(older.map(async (clip) => {
    try {
      const res = await fetch(mediaUrl(clip.hlsUrl));
      if (res.ok) clip.startSegment = playlistFragments(await res.text())[0]?.file;
    } catch { /* falls back to the save time */ }
  }));
  if (gen === generation) render();
}

/**
 * The replay's fragments, from hls.js or from the playlist itself.
 * @param {{ start: number, duration: number, uri: string, pdt?: number|null }[]} frags
 */
export function setReplayFragments(frags, duration) {
  if (!current) return;
  current.frags = frags.map((f) => ({ ...f, file: fileName(f.uri) }));
  current.duration = duration;
  render();
}

/** For players without hls.js (Safari's own HLS): read the fragments from the playlist. */
export async function fetchReplayFragments(playlistUrl) {
  const gen = generation;
  try {
    const res = await fetch(playlistUrl, { headers: authHeaders() });
    if (!res.ok || gen !== generation) return;
    const frags = playlistFragments(await res.text());
    const last = frags[frags.length - 1];
    setReplayFragments(frags, last ? last.start + last.duration : 0);
  } catch {
    // No markers; the replay plays as before
  }
}

export function clearReplayMarkers() {
  generation++;
  current = null;
  lastTime = null;
  resumeFrom = null;
  hideGapSign();
  dom.progressBar.querySelectorAll(".replay-marker, .replay-marker-tip").forEach((el) => el.remove());
  const nav = document.getElementById("replayNav");
  if (nav) {
    nav.innerHTML = "";
    nav.classList.add("hidden");
  }
}

/**
 * The open replay's period breaks, timeouts left out, for its sponsor clips
 * (#169): [{ n, start, end, surface, key }]. Empty until the fragments and
 * the recording's pause types are in.
 */
export function periodBreakSpans() {
  if (!current?.frags || !current.pausesLoaded) return [];
  return breakSpans(current.frags, current.pauses, current.first);
}

/** Fragments of an HLS media playlist with their start times. */
export function playlistFragments(text) {
  const frags = [];
  let start = 0;
  let duration = null;
  let pdt = null;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("#EXTINF:")) {
      duration = parseFloat(line.slice(8)) || 0;
    } else if (line.startsWith("#EXT-X-PROGRAM-DATE-TIME:")) {
      pdt = Date.parse(line.slice(25));
    } else if (line && !line.startsWith("#") && duration !== null) {
      frags.push({ start, duration, uri: line, file: fileName(line), pdt: isNaN(pdt) ? null : pdt });
      start += duration;
      duration = null;
      pdt = null;
    }
  }
  return frags;
}

// ============================
// Where things are in the replay
// ============================

/**
 * Period starts, timeouts, highlights and gaps, in seconds into the replay.
 * Pause segments are named pause{n}; the recording says which were timeouts.
 * Recordings from before pause types count every pause as a period break, as the API does.
 */
function layout() {
  const { frags, pauses, clips, first } = current;

  const periods = [{ number: 1, start: 0 }];
  const timeouts = [];
  for (const span of pauseSpans(frags, pauses, first)) {
    if (span.type === "timeout") {
      timeouts.push({ start: span.start });
    } else {
      // The period starts where play does, after the pause card
      periods.push({ number: periods.length + 1, start: span.end });
    }
  }

  const film = filmFragments(frags, first);
  const highlights = [];
  for (const clip of clips) {
    const start = clipStart(clip, film);
    if (start !== null) highlights.push({ clip, start });
  }
  highlights.sort((a, b) => a.start - b.start);
  highlights.forEach((h, i) => { h.number = i + 1; });

  return { periods, timeouts, highlights, gaps: gapSpans(frags, current.gaps, first) };
}

// ============================
// Drawing
// ============================

function render() {
  if (!current?.frags || !current.duration) return;
  const { periods, timeouts, highlights, gaps } = layout();
  current.gapsAt = gaps;
  renderBarMarkers(periods, timeouts, highlights, gaps);
  renderNav(periods, highlights, gaps);
}

function renderBarMarkers(periods, timeouts, highlights, gaps) {
  const bar = dom.progressBar;
  bar.querySelectorAll(".replay-marker, .replay-marker-tip").forEach((el) => el.remove());

  const tip = document.createElement("div");
  tip.className = "replay-marker-tip";
  tip.hidden = true;

  // The row under the player is the keyboard and screen-reader way to jump;
  // these are a pointer shortcut, kept out of the tab order.
  const add = (kind, start, label, { clip, icon, to = start } = {}) => {
    const marker = document.createElement("button");
    marker.type = "button";
    marker.className = `replay-marker replay-marker-${kind}`;
    marker.tabIndex = -1;
    marker.setAttribute("aria-label", `${label}, ${formatTime(start)}`);
    marker.style.left = pct(start) + "%";
    if (icon) marker.innerHTML = icon;

    // Seeking from the bar starts on mousedown; a marker seeks to its own time instead
    marker.addEventListener("mousedown", (e) => e.stopPropagation());
    marker.addEventListener("touchstart", (e) => e.stopPropagation(), { passive: true });
    marker.addEventListener("click", (e) => {
      e.stopPropagation();
      tip.hidden = true;
      seek(to);
    });
    marker.addEventListener("mouseenter", () => showTip(tip, start, label, clip));
    marker.addEventListener("mouseleave", () => { tip.hidden = true; });
    bar.appendChild(marker);
  };

  // The first period starts at 0:00: no marker needed there
  for (const p of periods.slice(1)) add("period", p.start, `Period ${p.number}`);
  for (const t of timeouts) add("timeout", t.start, "Timeout");
  for (const g of gaps) add("gap", g.start, gapText(g.seconds), { icon: GAP_SVG, to: beforeGap(g) });
  for (const h of highlights) {
    add("highlight", h.start, h.clip.label || `Höjdpunkt ${h.number}`, { clip: h.clip, icon: STAR_SVG });
  }
  bar.appendChild(tip);
}

function showTip(tip, start, label, clip) {
  const thumb = clip?.thumbnailUrl
    ? `<img src="${escapeHtml(mediaUrl(clip.thumbnailUrl))}" alt="" loading="lazy">`
    : "";
  tip.innerHTML = `${thumb}<span>${escapeHtml(label)}</span><span class="replay-marker-tip-time">${formatTime(start)}</span>`;
  const at = pct(start);
  tip.style.left = at + "%";
  // Keep the tip inside the player near either end
  tip.dataset.edge = at < 12 ? "start" : at > 88 ? "end" : "";
  tip.hidden = false;
}

function renderNav(periods, highlights, gaps) {
  const nav = document.getElementById("replayNav");
  if (!nav) return;
  const open = new Set([...nav.querySelectorAll('[aria-expanded="true"]')].map((b) => b.getAttribute("aria-controls")));
  nav.innerHTML = "";
  if (periods.length < 2 && highlights.length === 0 && gaps.length === 0) {
    nav.classList.add("hidden");
    return;
  }

  const row = document.createElement("div");
  row.className = "replay-nav-row";
  nav.appendChild(row);

  if (periods.length > 1) {
    for (const p of periods) {
      // The label starts with the visible text, so voice control finds it
      const btn = navButton(`P${p.number}`, `P${p.number}, period ${p.number} från ${formatTime(p.start)}`);
      btn.classList.add("replay-nav-period");
      btn.dataset.start = String(p.start);
      btn.addEventListener("click", () => seek(p.start));
      row.appendChild(btn);
    }
  }

  if (highlights.length > 0) {
    navList(nav, row, {
      id: "replayHighlights",
      className: "replay-nav-star",
      icon: STAR_SVG,
      text: String(highlights.length),
      label: `Höjdpunkter, ${highlights.length}`,
      open,
      items: highlights.map((h) => ({
        number: h.number, label: h.clip.label || `Höjdpunkt ${h.number}`, start: h.start, to: h.start,
      })),
    });
  }

  // The way to the gaps for touch, keyboard and screen readers (#270)
  if (gaps.length > 0) {
    navList(nav, row, {
      id: "replayGaps",
      className: "replay-nav-gaps",
      icon: GAP_SVG,
      text: gaps.length === 1 ? "1 avbrott" : `${gaps.length} avbrott`,
      open,
      items: gaps.map((g, i) => ({ number: i + 1, label: gapText(g.seconds), start: g.start, to: beforeGap(g) })),
    });
  }

  nav.classList.remove("hidden");
  markCurrentPeriod();
}

/** A button in the row that opens a list of places to jump to under it. */
function navList(nav, row, { id, className, icon, text, label, open, items }) {
  const toggle = navButton("", label);
  toggle.classList.add(className);
  toggle.innerHTML = `${icon}<span>${escapeHtml(text)}</span>`;
  toggle.setAttribute("aria-controls", id);
  toggle.setAttribute("aria-expanded", String(open.has(id)));
  row.appendChild(toggle);

  const list = document.createElement("ol");
  list.className = `replay-highlights ${className}-list`;
  list.id = id;
  list.hidden = !open.has(id);
  for (const item of items) {
    const li = document.createElement("li");
    const btn = navButton("");
    btn.innerHTML =
      `<span class="replay-highlights-num">${icon}${item.number}</span>` +
      `<span class="replay-highlights-label">${escapeHtml(item.label)}</span>` +
      `<span class="replay-highlights-time">${formatTime(item.start)}</span>`;
    btn.addEventListener("click", () => seek(item.to));
    li.appendChild(btn);
    list.appendChild(li);
  }
  nav.appendChild(list);

  toggle.addEventListener("click", () => {
    const nowOpen = toggle.getAttribute("aria-expanded") !== "true";
    toggle.setAttribute("aria-expanded", String(nowOpen));
    list.hidden = !nowOpen;
  });
}

function navButton(text, label) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "replay-nav-btn";
  btn.textContent = text;
  if (label) btn.setAttribute("aria-label", label);
  return btn;
}

/** Which period is playing, for the row's P buttons. */
function markCurrentPeriod() {
  const buttons = document.querySelectorAll("#replayNav .replay-nav-period");
  if (buttons.length === 0) return;
  const t = dom.video.currentTime || 0;
  let currentIdx = 0;
  buttons.forEach((btn, i) => {
    if (t >= Number(btn.dataset.start) - 0.5) currentIdx = i;
  });
  buttons.forEach((btn, i) => {
    if (i === currentIdx) btn.setAttribute("aria-current", "true");
    else btn.removeAttribute("aria-current");
  });
}

function pct(seconds) {
  return Math.max(0, Math.min(100, (seconds / current.duration) * 100));
}

function seek(seconds) {
  dom.video.currentTime = seconds;
  if (dom.video.paused) dom.video.play().catch(() => {});
}

// ============================
// "Avbrott, cirka 3 minuter saknas" (#270)
// ============================

/** Where playback was at the last timeupdate; null after a seek or a load. */
let lastTime = null;
/** Where the replay goes on after sponsor clips: a gap right there is passed too. */
let resumeFrom = null;
let gapSignTimer = null;

/** Just before the gap, but never before the film's beginning. */
function beforeGap(gap) {
  return Math.max(0, gap.start - GAP_LEAD_S);
}

/**
 * Sponsor clips in a period break are over, and the replay is loaded again at
 * `seconds`. That is a seek to the player, but not to the viewer: picture that
 * is missing from just there is told about.
 */
export function replayResumesAt(seconds) {
  resumeFrom = seconds;
}

function watchForGaps() {
  // During sponsor clips the time is the clip's, not the replay's
  if (isSponsorReelPlaying()) {
    lastTime = null;
    hideGapSign();
    return;
  }
  const { video } = dom;
  if (video.seeking) return;
  const to = video.currentTime;
  let from = lastTime;
  if (from === null && resumeFrom !== null) {
    // Playback starts on the spot; a step across it counts the gap at it
    from = resumeFrom - 0.1;
    resumeFrom = null;
  }
  lastTime = to;
  const gap = passed(current.gapsAt, from, to);
  if (gap) showGapSign(gap);
}

function showGapSign(gap) {
  const sign = document.getElementById("gapSign");
  if (!sign) return;
  clearTimeout(gapSignTimer);
  sign.classList.add("is-on");
  document.getElementById("gapSignText").textContent = gapText(gap.seconds);
  gapSignTimer = setTimeout(hideGapSign, GAP_SIGN_MS);
}

function hideGapSign() {
  clearTimeout(gapSignTimer);
  const sign = document.getElementById("gapSign");
  if (!sign || !sign.classList.contains("is-on")) return;
  sign.classList.remove("is-on");
  // Emptied once it has faded, so the next gap is read out even when it is as long as this one
  gapSignTimer = setTimeout(() => { document.getElementById("gapSignText").textContent = ""; }, 300);
}

// ============================
// Init
// ============================

export function initReplayMarkers() {
  dom.video.addEventListener("timeupdate", () => {
    // During sponsor clips the time is the clip's, not the replay's
    if (current && !isSponsorReelPlaying()) markCurrentPeriod();
    if (current) watchForGaps();
  });
  // A seek is not playback: it passes no gap, and the sign is about another place
  dom.video.addEventListener("seeking", () => {
    lastTime = null;
    hideGapSign();
  });

  // Space and Enter belong to the focused button here, not to the player's
  // play/pause shortcut on the document.
  document.getElementById("replayNav")?.addEventListener("keydown", (e) => {
    if (e.key === " " || e.key === "Enter") e.stopPropagation();
  });
}
