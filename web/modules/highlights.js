// === Highlights module ===
// Clip player for highlight clips. Fetching/rendering is handled by vod.js.

import Hls from "hls.js";
import { CONFIG } from "./config.js";
import { mediaUrl } from "./utils.js";
import { state, dom } from "./state.js";
import { authHeaders } from "./auth.js";
import { clearHash } from "./deeplink.js";
import { byClipTime } from "./replay-film.js";

let clipHls = null; // separate HLS.js instance for clip playback

// ============================
// Fetch clips from API
// ============================

/** Fetch all persistent clips from GET /api/clips */
export async function fetchAllClips() {
  try {
    const res = await fetch(`${CONFIG.API_URL}/api/clips`, {
      headers: authHeaders(),
    });
    if (!res.ok) {
      console.warn(`[highlights] GET /api/clips returned ${res.status}`);
      return [];
    }
    return await res.json();
  } catch (err) {
    console.warn("[highlights] GET /api/clips failed:", err);
    return [];
  }
}

/** A list from the API, or an empty one when it cannot be had. */
async function fetchList(path) {
  try {
    const res = await fetch(`${CONFIG.API_URL}${path}`, { headers: authHeaders() });
    if (res.ok) return await res.json();
    console.warn(`[highlights] GET ${path} → ${res.status}`);
  } catch (err) {
    console.warn(`[highlights] GET ${path} failed:`, err);
  }
  return [];
}

/**
 * Fetch the clips of one stream, for the carousel during a pause, or of every
 * recording a film is made of (#266).
 * Merges persistent index (GET /api/clips) with in-memory live clips
 * (GET /api/streams/:id/clips) and deduplicates by clip ID.
 * Falls back gracefully if either endpoint fails. Newest first.
 * @param {string | string[]} streamIds
 */
export async function fetchClipsForStream(streamIds) {
  const ids = [].concat(streamIds);
  const lists = await Promise.all([
    fetchList("/api/clips"),
    ...ids.map((id) => fetchList(`/api/streams/${encodeURIComponent(id)}/clips`)),
  ]);

  // Merge and deduplicate by clip ID, filter to these streams
  const seen = new Set();
  const merged = lists.flat()
    .filter((c) => {
      if (!ids.includes(c.streamId)) return false;
      if (seen.has(c.id)) return false;
      seen.add(c.id);
      return true;
    })
    .sort((a, b) => byClipTime(b, a));

  console.info(`[highlights] fetchClipsForStream(${ids.join(", ")}): ${merged.length} unique`);

  return merged;
}

// ============================
// Clip Player (mini-player)
// ============================

export function playClip(hlsUrl) {
  const container = dom.clipPlayer;
  const video = dom.clipVideo;
  if (!container || !video || !hlsUrl) return;

  destroyClipPlayer();

  container.classList.remove("hidden");

  if (Hls.isSupported()) {
    clipHls = new Hls({
      maxBufferLength: 10,
      maxMaxBufferLength: 20,
    });
    clipHls.loadSource(mediaUrl(hlsUrl));
    clipHls.attachMedia(video);
    clipHls.on(Hls.Events.MANIFEST_PARSED, () => {
      video.play().catch(() => {});
    });
    clipHls.on(Hls.Events.ERROR, (_event, data) => {
      if (data.fatal) {
        destroyClipPlayer();
      }
    });
  } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
    // Safari native HLS
    video.src = mediaUrl(hlsUrl);
    video.addEventListener("loadedmetadata", () => {
      video.play().catch(() => {});
    }, { once: true });
    video.addEventListener("error", () => {
      destroyClipPlayer();
    }, { once: true });
  }

  // Auto-close when clip finishes
  video.addEventListener("ended", () => {
    const inWebkitFs = video.webkitDisplayingFullscreen;
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
    const inFs = inWebkitFs || (fsEl && container.contains(fsEl));

    if (!inFs) {
      // Not in fullscreen — close immediately
      destroyClipPlayer();
      return;
    }

    // In fullscreen — exit first, then close once the exit actually completes.
    // (hiding the element before fullscreen exits causes the browser to stay
    // in fullscreen showing a black screen)
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      document.removeEventListener("fullscreenchange", finish);
      document.removeEventListener("webkitfullscreenchange", finish);
      video.removeEventListener("webkitendfullscreen", finish);
      destroyClipPlayer();
    };
    document.addEventListener("fullscreenchange", finish);
    document.addEventListener("webkitfullscreenchange", finish);
    video.addEventListener("webkitendfullscreen", finish, { once: true });
    setTimeout(finish, 1500); // safety fallback if events never fire

    if (inWebkitFs) {
      video.webkitExitFullscreen();
    } else {
      try {
        const p = (document.exitFullscreen || document.webkitExitFullscreen).call(document);
        if (p && p.catch) p.catch(finish);
      } catch (_) { finish(); }
    }
  }, { once: true });
}

export function destroyClipPlayer() {
  clearHash();
  if (clipHls) {
    clipHls.destroy();
    clipHls = null;
  }
  // Exit fullscreen if close button / error triggers destroy while in fullscreen
  if (dom.clipVideo && dom.clipVideo.webkitDisplayingFullscreen) {
    dom.clipVideo.webkitExitFullscreen();
  }
  const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
  if (fsEl && dom.clipPlayer && dom.clipPlayer.contains(fsEl)) {
    try { (document.exitFullscreen || document.webkitExitFullscreen).call(document); } catch (_) {}
  }
  if (dom.clipVideo) {
    dom.clipVideo.pause();
    dom.clipVideo.removeAttribute("src");
  }
  if (dom.clipPlayer) {
    dom.clipPlayer.classList.add("hidden");
  }
}

// ============================
// Init
// ============================

export function initHighlights() {
  // Close button for clip player
  const closeBtn = document.getElementById("clipPlayerClose");
  if (closeBtn) {
    closeBtn.addEventListener("click", destroyClipPlayer);
  }
}
