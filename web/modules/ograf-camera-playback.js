import { manualCardAt, cameraScoreboardAt } from './scoreboard-rules.js';

/**
 * Synthetic timeline events: { matchId, timeMs, type }, where type is
 * pause, timeout, resume, first-frame, final, ad-start or ad-end.
 * Times are match timeline milliseconds; first-frame follows resume.
 */
export function cameraGraphicAt({ matchId, timeMs, readings = [], commands = [], events = [], breakScores = new Map() }) {
  if (!matchId || !Number.isFinite(timeMs) || timeMs < 0) return null;
  const ordered = events.filter(e => e && e.matchId === matchId && Number.isFinite(e.timeMs) && e.timeMs >= 0 && e.timeMs <= timeMs)
    .slice().sort((a, b) => a.timeMs - b.timeMs);
  let activeBreak = null, waitingFrame = false, frameTime = null, final = null, ad = false;
  const interruptions = [];
  for (const e of ordered) {
    switch (e.type) {
      case 'ad-start': ad = true; interruptions.push(e.timeMs); break;
      case 'ad-end': ad = false; break;
      case 'pause': case 'timeout':
        activeBreak = e; waitingFrame = false; frameTime = null; interruptions.push(e.timeMs); break;
      case 'resume': activeBreak = null; waitingFrame = true; frameTime = null; break;
      case 'first-frame': if (waitingFrame) { frameTime = e.timeMs; waitingFrame = false; } break;
      case 'final': final = e; activeBreak = null; interruptions.push(e.timeMs); break;
    }
  }
  if (ad) return null;
  if (final) {
    const safeScore = breakScores.get(final.id) ?? cameraScoreboardAt(readings, matchId, final.timeMs).safeScore;
    return safeScore && timeMs < final.timeMs + 10000 ? { type: 'final', score: safeScore } : null;
  }
  if (activeBreak) {
    const safeScore = breakScores.get(activeBreak.id) ?? cameraScoreboardAt(readings, matchId, activeBreak.timeMs).safeScore;
    return safeScore ? { type: activeBreak.type, score: safeScore } : null;
  }
  const manual = manualCardAt(commands, matchId, timeMs, interruptions);
  if (manual) return { type: manual.type === 'show-panel' ? 'panel' : 'scoreboard', command: manual };
  if (waitingFrame || (frameTime !== null && timeMs < frameTime + 5000)) return null;
  const { shown } = cameraScoreboardAt(readings, matchId, timeMs);
  return shown ? { type: 'small', score: shown } : null;
}

/** Pure live deadline state. Pass monotonic milliseconds; reset on match/session change. */
export function liveGraphicDeadline(state, command, videoTimeMs, monotonicMs) {
  const previous = state ?? { deadlines: new Map(), expired: new Set() };
  if (!command || !Number.isFinite(videoTimeMs) || !Number.isFinite(monotonicMs)) return { state: previous, visible: false };
  const id = command.id;
  if (!id || previous.expired.has(id)) return { state: previous, visible: false };
  const remaining = Math.max(0, command.matchTimeMs + (command.durationMs ?? 5000) - videoTimeMs);
  if (!Number.isFinite(remaining)) return { state: previous, visible: false };
  const deadline = Math.min(previous.deadlines.get(id) ?? Infinity, monotonicMs + remaining);
  if (deadline === previous.deadlines.get(id) && monotonicMs < deadline) return { state: previous, visible: true };
  const deadlines = new Map(previous.deadlines);
  const expired = new Set(previous.expired);
  if (monotonicMs >= deadline) { expired.add(id); deadlines.delete(id); }
  else deadlines.set(id, deadline);
  return { state: { deadlines, expired }, visible: !expired.has(id) };
}
