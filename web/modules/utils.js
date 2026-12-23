// === Shared utility functions ===

import { CONFIG } from "./config.js";

export { formatBytes } from "./format-bytes.js";

/**
 * Resolve a media URL returned by the backend.
 *
 * Recorded media is no longer public, so the backend hands out its own paths
 * (e.g. /api/vod/:id/playlist.m3u8) rather than storage URLs, and those are
 * relative to the API rather than to the page. Absolute URLs — the live stream
 * straight from Restreamer — pass through untouched.
 */
export function mediaUrl(url) {
  if (!url) return url;
  return url.startsWith("/") ? `${CONFIG.API_URL}${url}` : url;
}

/** Escape HTML special characters to prevent XSS */
export function escapeHtml(str) {
  if (!str) return "";
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

/** Format seconds into a human-readable duration (e.g. "1h 23min") */
export function formatDuration(seconds) {
  if (!seconds || seconds <= 0) return "";
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h > 0) return `${h}h ${m}min`;
  if (m > 0) return `${m} min`;
  return `${s} sek`;
}

/** Format a date string into Swedish locale (e.g. "15 mar. 2026") */
export function formatDate(dateStr) {
  if (!dateStr) return "";
  try {
    const d = new Date(dateStr + "T12:00:00");
    return d.toLocaleDateString("sv-SE", {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
  } catch {
    return dateStr;
  }
}

/**
 * Format a date string with weekday in Swedish (e.g. "Lördag 28 mars 2026").
 * Uses T12:00:00 to avoid timezone-day-shift issues.
 */
export function formatDateFull(dateStr) {
  if (!dateStr) return "";
  try {
    const d = new Date(dateStr + "T12:00:00");
    const str = d.toLocaleDateString("sv-SE", {
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric",
    });
    // Capitalize first letter ("lördag 28 mars 2026" → "Lördag 28 mars 2026")
    return str.charAt(0).toUpperCase() + str.slice(1);
  } catch {
    return dateStr;
  }
}

/** Format seconds into player time display (e.g. "1:23:45") */
export function formatTime(seconds) {
  if (!seconds || !isFinite(seconds) || seconds < 0) return "0:00";
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
  }
  return `${m}:${String(sec).padStart(2, "0")}`;
}

/**
 * Copy text. The Clipboard API needs a secure page and permission; when it is
 * missing or refused, fall back to selecting a hidden textarea. Returns
 * whether the text is now on the clipboard.
 */
export async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to the older way.
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  area.remove();
  return ok;
}
