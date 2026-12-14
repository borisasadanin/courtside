// === What an upload from a camera says to the admin (#295) ===
//
// A camera keeps the match on the phone and uploads it afterwards. One entry
// of GET /api/admin/recordings becomes what Hantera shows: a status line,
// how far it has come, and what to do when it stands still.
//
// Rules only, with no DOM and no requests, so the API's test suite can run
// them (api/src/__tests__/upload-status.test.ts).

import { formatBytes } from "./format-bytes.js";

/** Nothing uploaded for this long: the photographer probably has to open the app. */
const STUCK_AFTER_MS = 24 * 60 * 60 * 1000;

/** How much is uploaded, 0–100, or null when the size is not known. Never 100 before all of it is. */
function percentOf({ receivedBytes, totalBytes }) {
  if (!(totalBytes > 0)) return null;
  const pct = Math.floor((Math.max(0, receivedBytes || 0) / totalBytes) * 100);
  return receivedBytes >= totalBytes ? 100 : Math.min(99, pct);
}

/**
 * { tone, text, detail, percent, stuck } for one recording.
 * tone     "wait" | "work" | "done" | "error"
 * text     the status, in a few words
 * detail   a sentence more, or ""
 * percent  for the progress bar, only while the upload is going on
 * stuck    whether it has stood still for a day
 */
export function uploadStatus(rec, now = Date.now()) {
  const camera = rec.cameraName ? `kamera ${rec.cameraName}` : "kameran";
  const local = rec.mode === "local";
  const line = (tone, text, detail = "") => ({ tone, text, detail, percent: null, stuck: false });

  switch (rec.state) {
    case "waiting": {
      const percent = percentOf(rec);
      const stuck = now - Date.parse(rec.updatedAt) > STUCK_AFTER_MS;
      const amount = percent === null
        ? ""
        : `${percent} % uppladdat (${formatBytes(rec.receivedBytes || 0)} av ${formatBytes(rec.totalBytes)})`;
      return { tone: "wait", text: `Väntar på uppladdning från ${camera}`, detail: amount, percent, stuck };
    }
    case "processing":
      return line("work", "Bearbetas", "Allt är uppladdat. Reprisen görs i ordning och läggs upp av sig själv.");
    case "done":
      return line("done", "Klar", local ? "Reprisen är upplagd." : "Reprisen är bytt mot kamerans inspelning.");
    case "not_needed":
      return line("done", "Behövs inte", "Sändningen var hel, så inget behövde laddas upp.");
    case "failed": {
      // swapped: the replay is the camera's all the same, but a piece of the match is missing in it
      const kept = local || rec.swapped
        ? "Inspelningen finns kvar på telefonen."
        : "Den tidigare reprisen ligger kvar, och inspelningen finns kvar på telefonen.";
      const error = rec.error ? String(rec.error).replace(/([^.!?])$/, "$1.") : "";
      return line("error", "Något gick fel", [error, kept].filter(Boolean).join(" "));
    }
    case "deleted":
      return line("done", "Matchen är borttagen", "Inget mer laddas upp. Inspelningen kan finnas kvar på telefonen.");
    default:
      // A newer API may know more states than this page
      return line("wait", `Inspelning från ${camera}`);
  }
}

/** The line in Hantera's overview, or "" when nothing needs saying. */
export function uploadsSummary(recordings) {
  const count = (state) => recordings.filter((r) => r.state === state).length;
  const failed = count("failed");
  const waiting = count("waiting");
  const working = count("processing");
  return [
    failed && (failed === 1 ? "1 uppladdning gick fel" : `${failed} uppladdningar gick fel`),
    waiting && `${waiting} väntar på uppladdning`,
    working && `${working} bearbetas`,
  ].filter(Boolean).join(" · ");
}

/** What needs the admin's eye first: failed, then waiting, being made, and the finished ones. */
export function byUrgency(a, b) {
  const rank = (r) => {
    const i = ["failed", "waiting", "processing"].indexOf(r.state);
    return i === -1 ? 3 : i;
  };
  return rank(a) - rank(b) || String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? ""));
}
