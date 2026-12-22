import { manualCardAt, cameraScoreboardAt } from './scoreboard-rules.js';

/**
 * Synthetic timeline events: { matchId, timeMs, type }, where type is
 * pause, timeout, resume, first-frame, final, ad-start or ad-end.
 * Times are match timeline milliseconds; first-frame follows resume.
 */
export function cameraGraphicAt({ matchId, timeMs, readings = [], commands = [], events = [] }) {
  if (!matchId || !Number.isFinite(timeMs) || timeMs < 0) return null;
  const ordered = events.filter(e => e && e.matchId === matchId && Number.isFinite(e.timeMs) && e.timeMs >= 0 && e.timeMs <= timeMs)
    .slice().sort((a, b) => a.timeMs - b.timeMs);
  let breakType = null, waitingFrame = false, frameTime = null, finalTime = null, ad = false;
  const interruptions = [];
  for (const e of ordered) {
    switch (e.type) {
      case 'ad-start': ad = true; break;
      case 'ad-end': ad = false; break;
      case 'pause': case 'timeout':
        breakType = e.type; waitingFrame = false; frameTime = null; interruptions.push(e.timeMs); break;
      case 'resume': breakType = null; waitingFrame = true; frameTime = null; break;
      case 'first-frame': if (waitingFrame) { frameTime = e.timeMs; waitingFrame = false; } break;
      case 'final': finalTime = e.timeMs; breakType = null; interruptions.push(e.timeMs); break;
    }
  }
  if (ad) return null;
  if (finalTime !== null) {
    const { safeScore } = cameraScoreboardAt(readings, matchId, finalTime);
    return safeScore && timeMs < finalTime + 10000 ? { type: 'final', score: safeScore } : null;
  }
  if (breakType) {
    const start = ordered.filter(e => e.type === breakType).at(-1).timeMs;
    const { safeScore } = cameraScoreboardAt(readings, matchId, start);
    return safeScore ? { type: breakType, score: safeScore } : null;
  }
  const manual = manualCardAt(commands, matchId, timeMs, interruptions);
  if (manual) return { type: manual.type === 'show-panel' ? 'panel' : 'scoreboard', command: manual };
  if (waitingFrame || (frameTime !== null && timeMs < frameTime + 5000)) return null;
  const { shown } = cameraScoreboardAt(readings, matchId, timeMs);
  return shown ? { type: 'small', score: shown } : null;
}

/** Pure live deadline state. Pass monotonic milliseconds; reset on match/session change. */
export function liveGraphicDeadline(state, command, videoTimeMs, monotonicMs) {
  const previous = state ?? { deadlines: {}, expired: [] };
  const deadlines = { ...previous.deadlines };
  const expired = new Set(previous.expired);
  if (!command || !Number.isFinite(videoTimeMs) || !Number.isFinite(monotonicMs)) return { state: { deadlines, expired: [...expired] }, visible: false };
  const id = command.id;
  if (!id || expired.has(id)) return { state: { deadlines, expired: [...expired] }, visible: false };
  const remaining = Math.max(0, command.matchTimeMs + (command.durationMs ?? 5000) - videoTimeMs);
  if (!Number.isFinite(remaining)) return { state: { deadlines, expired: [...expired] }, visible: false };
  deadlines[id] = Math.min(deadlines[id] ?? Infinity, monotonicMs + remaining);
  if (monotonicMs >= deadlines[id]) { expired.add(id); delete deadlines[id]; }
  return { state: { deadlines, expired: [...expired] }, visible: !expired.has(id) };
}
