// === One film out of several recordings (#264–#266, #270) ===
//
// A match filmed by one camera is one film, also when the app was restarted
// in the middle: its playlist then plays segments from several recordings,
// and their file names may be the same. So a segment is known by its
// recording and its file name together:
//
//   /api/media/<recording id>/<file>
//
// Pauses and gaps say which recording they mean in `recording`, left out for
// the film's first one; a clip says it in `streamId`. Answers from an API
// without these fields are a film of one recording, and work as before.
//
// Rules only, with no DOM and no requests, so the API's test suite can run
// them (api/src/__tests__/replay-film.test.ts).

/** Two timeupdates further apart than this were a jump, not playback (#169). */
export const MAX_PLAY_STEP_S = 2;

/** Clips made before ABL-046 start about this long before they were saved (CLIP_DURATION_SECONDS in the API). */
const CLIP_SECONDS = 8;
/** A clip ends about this long after the star was pressed (#267). */
const CLIP_AFTER_PRESS_S = 2;

// ============================
// Which recording
// ============================

/** The file name of a playlist URI, without its folder or query. */
export function fileName(uri) {
  return String(uri).split("?")[0].split("/").pop();
}

/** The recording a segment is in, from its address; null when the address does not say. */
export function recordingOf(uri) {
  const m = /\/api\/media\/([^/?#]+)\/[^?#]/.exec(String(uri ?? ""));
  return m ? m[1] : null;
}

/** The film's recordings in order; one from an API that does not know of films is its own. */
export function recordingIdsOf(vod) {
  const ids = Array.isArray(vod?.recordingIds) ? vod.recordingIds.filter(Boolean) : [];
  return ids.length > 0 ? ids : vod?.id ? [vod.id] : [];
}

/** recording id → the film it is part of, for finding a clip's film. */
export function filmsByRecording(vods) {
  const films = new Map();
  for (const vod of vods ?? []) {
    for (const id of [vod.id, ...recordingIdsOf(vod)]) films.set(id, vod);
  }
  return films;
}

/**
 * The fragments with their recording and file name filled in. `first` is the
 * film's first recording, which everything that names none belongs to. Without
 * it, that is the recording the film starts with.
 */
export function filmFragments(frags, first) {
  const named = (frags ?? []).map((f) => ({
    ...f,
    file: f.file ?? fileName(f.uri ?? ""),
    recording: f.recording ?? recordingOf(f.uri),
  }));
  const home = first ?? named.find((f) => f.recording)?.recording ?? "";
  return { home, frags: named.map((f) => ({ ...f, recording: f.recording ?? home })) };
}

// ============================
// When things happened
// ============================

/** When a highlight happened: when the star was pressed, or on older clips when it was saved. */
export function clipTime(clip) {
  return clip.pressedAt && !isNaN(Date.parse(clip.pressedAt)) ? clip.pressedAt : clip.createdAt;
}

/** Highlights in the order they happened. A press that arrived late is not last (#267). */
export function byClipTime(a, b) {
  return Date.parse(clipTime(a)) - Date.parse(clipTime(b)) || 0;
}

/**
 * Where a clip starts in the film, in seconds, or null when that cannot be
 * told: at its first segment, or failing that by the clock, where the
 * playlist carries wall-clock times.
 */
export function clipStart(clip, film) {
  if (clip.startSegment) {
    const first = film.frags.find((f) => f.recording === clip.streamId && f.file === clip.startSegment);
    if (first) return first.start;
  }

  const at = clipTime(clip) === clip.createdAt
    ? Date.parse(clip.createdAt) - CLIP_SECONDS * 1000
    : Date.parse(clip.pressedAt) - (CLIP_SECONDS - CLIP_AFTER_PRESS_S) * 1000;
  // Its own recording when the film still has segments from it
  const own = film.frags.filter((f) => f.recording === clip.streamId);
  let match = null;
  for (const f of own.length > 0 ? own : film.frags) {
    if (f.pdt != null && f.pdt <= at) match = f;
  }
  if (!match || at > match.pdt + (match.duration + CLIP_SECONDS) * 1000) return null;
  return match.start + Math.min(match.duration, (at - match.pdt) / 1000);
}

// ============================
// Gaps (#270)
// ============================

/**
 * Where picture is missing: [{ start, seconds }], in order. `start` is where
 * the picture comes back; the missing time itself takes no room in the film.
 * A gap whose segment is not in the film is left out.
 */
export function gapSpans(frags, gaps, first) {
  const film = filmFragments(frags, first);
  const spans = [];
  for (const gap of Array.isArray(gaps) ? gaps : []) {
    const seconds = Number(gap?.seconds);
    if (!(seconds > 0) || !gap.before) continue;
    const recording = gap.recording ?? film.home;
    const after = film.frags.find((f) => f.recording === recording && f.file === gap.before);
    if (after) spans.push({ start: after.start, seconds });
  }
  return spans.sort((a, b) => a.start - b.start);
}

/** "cirka 20 sekunder", "cirka 3 minuter", "cirka 1 timme och 10 minuter". */
export function aboutHowLong(seconds) {
  const s = Math.max(5, Math.round(seconds / 5) * 5);
  if (s < 60) return `cirka ${s} sekunder`;
  let minutes = Math.round(seconds / 60);
  if (minutes < 60) return `cirka ${minutes} ${minutes === 1 ? "minut" : "minuter"}`;
  minutes = Math.round(minutes / 5) * 5;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return `cirka ${hours} ${hours === 1 ? "timme" : "timmar"}${rest ? ` och ${rest} minuter` : ""}`;
}

/** What the player's sign and the gap's mark say. */
export function gapText(seconds) {
  return `Avbrott, ${aboutHowLong(seconds)} saknas`;
}

/**
 * The first of `points` ({ start }) that playback from `from` to `to` seconds
 * passed, or null. Only ordinary playback counts: not while seeking, not
 * backwards, and not a jump.
 */
export function passed(points, from, to, { seeking = false } = {}) {
  if (seeking) return null;
  if (!Number.isFinite(from) || !Number.isFinite(to)) return null;
  if (to <= from || to - from > MAX_PLAY_STEP_S) return null;
  return (points ?? []).find((p) => from < p.start && to >= p.start) ?? null;
}
