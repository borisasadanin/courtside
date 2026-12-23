// === The way from Hantera to /lag ===
//
// Teams and viewers in SportAlong have a page of their own. The link shows only
// where the club uses SportAlong; everywhere else Hantera looks as it did.

import { CONFIG } from "./config.js";
import { state } from "./state.js";

export async function showLagLink() {
  const link = document.getElementById("adminLagLink");
  if (!link || !state.adminToken) return;
  let enabled = false;
  try {
    const res = await fetch(`${CONFIG.API_URL}/api/viewer-admin/status`, { headers: { "X-Admin-Token": state.adminToken } });
    enabled = res.ok && (await res.json()).enabled === true;
  } catch { /* no link */ }
  link.classList.toggle("hidden", !enabled);
}
