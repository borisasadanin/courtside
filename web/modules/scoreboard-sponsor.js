import { authHeaders } from "./auth.js";
import { CONFIG } from "./config.js";
import { fetchSurfaces, isSponsorReelPlaying } from "./sponsors.js";
import { dom, state } from "./state.js";
import { mediaUrl } from "./utils.js";
import { getViewerId } from "./viewer-id.js";

const REFRESH_MS = 30_000;
const FETCH_TIMEOUT_MS = 8_000;
const SEEN_AFTER_MS = 10_000;
const TICK_MS = 250;

function parentOf(element) {
  return element.parentElement ?? element.getRootNode().host ?? null;
}

function containsRow(ancestor, row) {
  for (let el = row; el; el = parentOf(el)) if (el === ancestor) return true;
  return false;
}

export function scoreboardAccent(value) {
  return typeof value === "string" && value.length === 7 && /^#[0-9a-f]{6}$/i.test(value) ? value : null;
}

/** Follow the current agreement for one opened stream or replay. Measure only the row the player mounts. */
export function watchScoreboardSponsor({ stream, vod }, onChange) {
  if ((!stream && !vod) || (stream && vod) || !dom.wrapper) {
    onChange(null);
    return { setRow() {}, dispose() {} };
  }
  const where = stream ? { stream } : { vod };
  const mode = stream ? "live" : "replay";
  const { wrapper, video, overlay } = dom;
  const seen = new Set();
  let disposed = false;
  let sponsor = null;
  let request = null;
  let refreshedAt = -Infinity;
  let row = null;
  let inView = false;
  let since = null;
  let image = null;

  const intersection = typeof IntersectionObserver === "function" ? new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (entry.target !== row) continue;
      inView = entry.isIntersecting && entry.intersectionRatio >= 0.99;
      if (!inView) since = null;
    }
    measure();
  }, { threshold: [0, 0.99] }) : null;

  const checkMutations = (entries) => {
    if (row && entries.some(({ target, type }) => (
      target === overlay || containsRow(target, row) || (type === "attributes" && row.contains(target)) || !row.isConnected
    ))) measure();
  };
  const observed = { attributes: true, attributeFilter: ["class", "hidden", "style", "src"], childList: true, subtree: true };
  const mutations = typeof MutationObserver === "function" ? new MutationObserver(checkMutations) : null;
  const graphicMutations = typeof MutationObserver === "function" ? new MutationObserver(checkMutations) : null;
  mutations?.observe(wrapper, observed);

  function setSponsor(next) {
    if (sponsor?.id === next?.id && sponsor?.name === next?.name && sponsor?.logoUrl === next?.logoUrl
        && sponsor?.accent === next?.accent && sponsor?.variant === next?.variant) return;
    since = null;
    setRow(null);
    sponsor = next;
    onChange(next);
  }

  async function refresh() {
    if (disposed || document.hidden || request) return;
    const controller = new AbortController();
    request = controller;
    refreshedAt = performance.now();
    const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const { surfaces } = await fetchSurfaces(where, { signal: controller.signal, fresh: true });
      if (disposed) return;
      const picked = surfaces.scoreboard?.[0];
      const next = picked?.id && picked?.name && picked?.logoUrl ? {
        id: picked.id,
        name: picked.name,
        logoUrl: new URL(mediaUrl(picked.logoUrl), window.location.href).href,
        accent: scoreboardAccent(picked.accent),
        variant: picked.variant === "premium" ? "premium" : "classic",
      } : null;
      setSponsor(next);
    } catch {
      if (!disposed) setSponsor(null);
    } finally {
      clearTimeout(timeout);
      request = null;
    }
  }

  function onVisibilityChange() {
    since = null;
    if (document.hidden) return;
    if (performance.now() - refreshedAt >= REFRESH_MS) {
      setSponsor(null);
      refresh();
    }
    measure();
  }

  function onImageError(event) {
    if (event.target === row?.querySelector("img")) setSponsor(null);
  }

  function setRow(element) {
    if (row === element || (disposed && element)) return;
    if (row) {
      row.removeEventListener("load", measure, true);
      row.removeEventListener("error", onImageError, true);
    }
    intersection?.disconnect();
    graphicMutations?.disconnect();
    row = element;
    image = null;
    since = null;
    inView = !intersection;
    if (row) {
      intersection?.observe(row);
      const root = row.getRootNode();
      if (root.host) graphicMutations?.observe(root, observed);
      row.addEventListener("load", measure, true);
      row.addEventListener("error", onImageError, true);
      const img = row.querySelector("img");
      if (img?.getAttribute("src") && img.complete && !img.naturalWidth) {
        setSponsor(null);
        return;
      }
      measure();
    }
  }

  function readable() {
    if (!row?.isConnected || !containsRow(wrapper, row) || document.hidden || !inView) return false;
    if (video?.webkitDisplayingFullscreen || document.fullscreenElement === video
        || document.pictureInPictureElement === video) return false;
    if (isSponsorReelPlaying() || wrapper.classList.contains("sponsor-reel") || state.isPlayingHighlights) return false;
    const pause = state.currentStatus === "paused" && wrapper.classList.contains("has-camera-pause");
    if (mode === "live" ? state.currentStatus !== "live" && !pause : !state.isVodMode) return false;
    if (overlay && !pause && !overlay.classList.contains("hidden")) return false;
    const rect = row.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0 || rect.top < 0 || rect.left < 0
        || rect.bottom > window.innerHeight || rect.right > window.innerWidth) return false;
    for (let el = row; el; el = parentOf(el)) {
      const style = getComputedStyle(el);
      if (style.visibility !== "visible" || style.display === "none" || Number(style.opacity) === 0) return false;
    }
    return Boolean(image?.complete && image.naturalWidth > 0 && image.src === sponsor.logoUrl);
  }

  function measure() {
    if (disposed || !sponsor || seen.has(sponsor.id)) return;
    const img = row?.querySelector("img");
    if (img !== image) {
      image = img;
      since = null;
    }
    if (!readable()) {
      since = null;
      return;
    }
    const now = performance.now();
    since ??= now;
    if (now - since < SEEN_AFTER_MS) return;
    seen.add(sponsor.id);
    try {
      fetch(`${CONFIG.API_URL}/api/sponsors/events`, {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ viewerId: getViewerId(), ...where, sponsorId: sponsor.id, surface: "scoreboard", kind: "seen", mode }),
        keepalive: true,
      }).catch(() => {});
    } catch {
      // Measurement must never interrupt the player.
    }
  }

  function onFullscreenChange() {
    since = null;
    measure();
  }

  document.addEventListener("visibilitychange", onVisibilityChange);
  document.addEventListener("fullscreenchange", onFullscreenChange);
  video?.addEventListener("webkitbeginfullscreen", onFullscreenChange);
  video?.addEventListener("webkitendfullscreen", onFullscreenChange);
  const poll = setInterval(refresh, REFRESH_MS);
  const timer = setInterval(measure, TICK_MS);
  refresh();

  return {
    setRow,
    dispose() {
      disposed = true;
      request?.abort();
      clearInterval(poll);
      clearInterval(timer);
      mutations?.disconnect();
      setRow(null);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      document.removeEventListener("fullscreenchange", onFullscreenChange);
      video?.removeEventListener("webkitbeginfullscreen", onFullscreenChange);
      video?.removeEventListener("webkitendfullscreen", onFullscreenChange);
    },
  };
}
