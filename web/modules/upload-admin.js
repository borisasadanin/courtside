// === Uploads from the cameras, in Hantera → Inspelningar (#295) ===
//
// After a match the camera app uploads what it recorded on the phone, and the
// replay is swapped for it. Nobody has to do anything for that, so this is
// only to see how it goes: which camera is waited for, how much has come, and
// what went wrong. An upload that has stood still for a day says what to do.
//
// An API from before local recordings has no such list: then nothing shows.

import { CONFIG } from "./config.js";
import { state } from "./state.js";
import { escapeHtml, formatDate } from "./utils.js";
import { formatWhen } from "./invites.js";
import { uploadStatus, uploadsSummary, byUrgency } from "./upload-status.js";

/** How often the list is renewed while its page is open (ms). */
const POLL_MS = 15000;

let pollTimer = null;

/** Draw the list and the line in the overview. Renews itself while the page Inspelningar is open. */
export async function renderUploads() {
  const section = document.getElementById("adminUploads");
  const list = document.getElementById("adminUploadList");
  if (!section || !list) return;
  clearTimeout(pollTimer);

  let recordings = null;
  try {
    const res = await fetch(`${CONFIG.API_URL}/api/admin/recordings`, {
      headers: { "X-Admin-Token": state.adminToken },
    });
    if (res.ok) recordings = await res.json();
    else if (res.status === 404) recordings = [];
  } catch {
    // What is on screen stays; the next round tries again
  }

  if (Array.isArray(recordings)) {
    const row = document.getElementById("adminRowUploadsSub");
    const summary = uploadsSummary(recordings);
    if (row) {
      row.textContent = summary;
      row.classList.toggle("hidden", !summary);
    }
    section.classList.toggle("hidden", recordings.length === 0);
    const html = recordings.sort(byUrgency).map(uploadItem).join("");
    // Only when something changed, so a screen reader or a selection is left alone
    if (list.dataset.shown !== html) {
      list.dataset.shown = html;
      list.innerHTML = html;
    }
  }

  if (pageOpen()) pollTimer = setTimeout(() => { if (pageOpen()) renderUploads(); }, POLL_MS);
}

function pageOpen() {
  const page = document.getElementById("adminUploads")?.closest("[data-admin-page]");
  return Boolean(state.adminToken) && Boolean(page?.offsetParent) && !document.hidden;
}

function uploadItem(rec) {
  const status = uploadStatus(rec);
  const teams = [rec.homeTeam, rec.awayTeam].filter(Boolean).map(escapeHtml).join(" – ") || "Inspelning";
  const changed = rec.updatedAt && !isNaN(Date.parse(rec.updatedAt)) ? formatWhen(rec.updatedAt) : "";
  const meta = [
    rec.matchDate && formatDate(rec.matchDate),
    rec.mode === "local" ? "Sändes inte live" : "",
    // The status line names the camera only while it is waited for
    rec.state !== "waiting" && rec.cameraName ? `Kamera ${rec.cameraName}` : "",
    changed && `Uppdaterad ${changed}`,
  ].filter(Boolean).map(escapeHtml).join(" · ");
  const bar = status.percent === null ? "" : `
        <div class="storage-bar" role="progressbar" aria-label="Uppladdat" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${status.percent}">
          <div class="storage-bar-fill" style="width: ${status.percent}%"></div>
        </div>`;
  return `
      <li class="upload-item" data-tone="${status.tone}">
        <div class="upload-match">${teams}</div>
        <div class="upload-status">${escapeHtml(status.text)}</div>${bar}
        ${status.detail ? `<div class="upload-detail">${escapeHtml(status.detail)}</div>` : ""}
        ${status.stuck ? `<div class="upload-stuck">Inget har hänt${changed ? ` sedan ${escapeHtml(changed)}` : " på länge"}. Be den som filmade att öppna kameraappen på wifi.</div>` : ""}
        <div class="upload-meta">${meta}</div>
      </li>`;
}

export function initUploads() {
  document.addEventListener("visibilitychange", () => { if (pageOpen()) renderUploads(); });
}
