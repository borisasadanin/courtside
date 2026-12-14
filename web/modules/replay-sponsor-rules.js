// === When a replay plays sponsor clips (#167–#170) ===
//
// The rules only, with no DOM and no requests, so the API's test suite can
// run them (api/src/__tests__/replay-sponsor-rules.test.ts):
//
//   - "Hoppa över" shows 3 s into a clip, and only in a replay. (#167)
//   - start clips when the replay is played from its beginning. (#168)
//   - which period breaks there are: every pause that was not a timeout.
//     The first gives p1, the second p2, the third p3, the rest ot. (#169)
//   - that playback reached a break: it played across the break's start,
//     not a seek and not a jump. Each break once per opened replay. (#169)
//   - where the replay stands after its end clips: at its end. (#170)
//
// Live has its own rules in sponsors.js and player.js; these are not used there.
// A replay can be a film out of several recordings: see replay-film.js (#265).

import { MAX_PLAY_STEP_S, fileName, filmFragments } from "./replay-film.js";

export { MAX_PLAY_STEP_S, fileName };

/** In a replay, "Hoppa över" shows this far into each clip (#167). */
export const SKIP_AFTER_S = 3;

/** A replay opened this close to its beginning counts as played from the start (#168). */
const START_SLACK_S = 0.5;

/**
 * Whether "Hoppa över" shows now: only when the reel may be skipped (a
 * replay), once the clip really plays and is 3 s in.
 */
export function skipShown({ skippable, started, currentTime }) {
  return Boolean(skippable) && Boolean(started) && currentTime >= SKIP_AFTER_S;
}

/**
 * Whether opening a replay at `startAt` seconds gives the start clips: from
 * the beginning yes, opened somewhere in the match (a highlight, a link) no.
 */
export function replayStartClipsDue(startAt) {
  return !(startAt > START_SLACK_S);
}

/**
 * Where the replay stands after its end clips (#170): at its end, just short
 * of the very last moment so that loading it there is not another "ended".
 */
export function replayEndPosition(duration) {
  return Number.isFinite(duration) && duration > 0 ? Math.max(0, duration - 0.25) : 0;
}

/**
 * The replay's pauses, in seconds into it, in order:
 * [{ n, recording, start, end, type, key }].
 * Pause segments are named pause{n}_…; the recording's `pauses` say which
 * pause was a timeout. Recordings from before pause types have no type, and
 * every pause counts as a period break, as the API does. Each recording of a
 * film counts its pauses from 1, so they are told apart by recording too (#266).
 *
 * @param {{ start: number, duration: number, uri?: string, file?: string }[]} frags
 * @param {{ n: number, type?: string, recording?: string }[]} pauses
 * @param {string} [first] the film's first recording, which a pause that names none is in
 */
export function pauseSpans(frags, pauses, first) {
  const film = filmFragments(frags, first);
  // The first recording's keep the plain number, as before there were films
  const keyOf = (recording, n) => (recording === film.home ? String(n) : `${recording}:${n}`);
  const typeOf = new Map((Array.isArray(pauses) ? pauses : [])
    .map((p) => [keyOf(p.recording ?? film.home, Number(p.n)), p.type]));
  const spans = new Map();
  for (const f of film.frags) {
    const m = /^pause(\d+)_/.exec(f.file);
    if (!m) continue;
    const n = Number(m[1]);
    const key = keyOf(f.recording, n);
    const span = spans.get(key)
      ?? { n, recording: f.recording, start: f.start, end: f.start, type: typeOf.get(key) ?? "period", key };
    span.start = Math.min(span.start, f.start);
    span.end = Math.max(span.end, f.start + f.duration);
    spans.set(key, span);
  }
  return [...spans.values()].sort((a, b) => a.start - b.start);
}

/** The surface of the index-th period break, from 0: p1, p2, p3, then ot. */
export function breakSurface(index) {
  return ["p1", "p2", "p3"][index] ?? "ot";
}

/**
 * The replay's period breaks, timeouts left out: [{ n, start, end, surface, key }].
 * The fourth break and later are overtime, each its own `key`.
 */
export function periodBreakSpans(frags, pauses, first) {
  return pauseSpans(frags, pauses, first)
    .filter((s) => s.type !== "timeout")
    .map((s, i) => ({ n: s.n, start: s.start, end: s.end, surface: breakSurface(i), key: `break:${s.key}` }));
}

/**
 * The break that playback from `from` to `to` seconds reached, or null.
 * Only ordinary playback counts: not while seeking, not backwards, not a jump
 * of more than 2 s. A break in `played` has had its clips already. When one
 * step crosses two breaks (it cannot within 2 s, but still), the first wins.
 */
export function crossedBreak(breaks, from, to, { seeking = false, played } = {}) {
  if (seeking) return null;
  if (!Number.isFinite(from) || !Number.isFinite(to)) return null;
  if (to <= from || to - from > MAX_PLAY_STEP_S) return null;
  for (const b of breaks ?? []) {
    if (played?.has(b.key)) continue;
    if (from < b.start && to >= b.start) return b;
  }
  return null;
}
