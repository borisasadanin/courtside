// === What the scoreboard shows at a moment in the video ===
//
// The server tells, per segment, what changed on the hall's scoreboard and
// when, in seconds from the segment's first picture (api/src/scoreboard.ts).
// A figure is trusted only after several readings, so a change may be told in
// a later segment than the one it happened in: its time is then negative.
//
// Rules only, with no DOM and no requests, so the API's test suite can run
// them (api/src/__tests__/scoreboard-rules.test.ts).

/** The server tells a change at most this long after it happened. */
const MAX_AGE_S = 10;
/** Nothing heard from the scoreboard for this long: better no figures than old ones. */
export const SILENT_AFTER_S = 5;

/** "<recording>/<file>": the last two parts of a segment's address. */
export function segmentKey(uri) {
  return String(uri ?? "").split("?")[0].split("/").slice(-2).join("/");
}

/** The unbroken feed a segment is in. The clock does not run on from one to the next. */
function feedOf(key) {
  const m = /^(.*\/)?(p\d+|pause\d+)_(?:(r\d+)_)?/.exec(key);
  return m ? `${m[1] ?? ""}${m[2]}/${m[3] ?? ""}` : key;
}

/** The last fragment that has started at `time`, or -1. */
function indexAt(frags, time) {
  let low = 0;
  let high = frags.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (frags[mid].start <= time) low = mid + 1;
    else high = mid - 1;
  }
  return high;
}

/** Match milliseconds at the current frame, from fresh metadata in its segment. */
export function matchTimeAt(frags, records, time) {
  const index = indexAt(frags, time);
  if (index < 0) return null;
  const fragment = frags[index];
  const offset = time - fragment.start;
  if (offset > fragment.duration + 0.05) return null;
  const anchors = records.get(segmentKey(fragment.uri))?.matchAnchors;
  if (!Array.isArray(anchors)) return null;
  for (let i = anchors.length - 1; i >= 0; i--) {
    const anchor = anchors[i];
    if (!Array.isArray(anchor)) continue;
    const [at, matchMs] = anchor;
    const elapsed = offset - at;
    if (!Number.isFinite(elapsed) || elapsed < -0.001) continue;
    return Number.isSafeInteger(matchMs) && matchMs >= 0 && elapsed <= 1
      ? Math.max(0, Math.round(matchMs + elapsed * 1000))
      : null;
  }
  return null;
}

/** Resolve an unanchored synthetic pause only from an adjacent anchored feed. */
export function pauseTimeAt(frags, records, time, events, matchId) {
  const here = indexAt(frags, time);
  if (here < 0 || time > frags[here].start + frags[here].duration + 0.05) return null;
  const key = segmentKey(frags[here].uri);
  if (!/(?:^|\/)pause\d+_/.test(key)) return null;
  const feed = feedOf(key);
  let first = here;
  while (first > 0 && feedOf(segmentKey(frags[first - 1].uri)) === feed) first--;
  if (first === 0) return null;
  const previous = frags[first - 1];
  if (Math.abs(previous.start + previous.duration - frags[first].start) > 0.25) return null;
  const anchors = records.get(segmentKey(previous.uri))?.matchAnchors;
  if (!Array.isArray(anchors)) return null;
  const end = anchors.filter(a => Array.isArray(a) && Number.isFinite(a[0]) &&
    a[0] >= previous.duration - 2 && a[0] <= previous.duration + 0.05 &&
    Number.isSafeInteger(a[1]) && a[1] >= 0).sort((a, b) => b[0] - a[0])[0];
  if (!end) return null;
  const candidates = (events ?? []).filter(e => e?.matchId === matchId && e.type === "pause" &&
    Number.isFinite(e.timeMs) && e.timeMs >= end[1] && e.timeMs - end[1] <= 2000);
  if (candidates.length !== 1) return null;
  const event = candidates[0];
  // A later interruption makes the frozen timeline ambiguous; suppress it.
  if ((events ?? []).some(e => e?.matchId === matchId && e.timeMs > event.timeMs &&
    ["ad-start", "resume", "final", "timeout"].includes(e.type))) return null;
  return event.timeMs;
}

/**
 * The scoreboard at `time` seconds into the video, or null when there is
 * nothing to show.
 *
 * frags    the playlist's fragments in order: { start, duration, uri }
 * records  segmentKey → what the server said about that segment
 *
 * Returns { own, opponent, period, clock }, each null when not known. `clock`
 * is { hundredths, seconds }: what the board shows, and whether it shows
 * seconds and tenths instead of minutes and seconds.
 */
export function scoreboardAt(frags, records, time) {
  const here = indexAt(frags, time);
  if (here < 0 || frags[here].start + frags[here].duration + SILENT_AFTER_S < time) return null;
  const keyOf = (i) => segmentKey(frags[i].uri);
  const feed = feedOf(keyOf(here));
  const inReach = (i) => i >= 0 && i < frags.length && feedOf(keyOf(i)) === feed;

  let first = here;
  while (inReach(first - 1) && frags[first - 1].start + frags[first - 1].duration > time - SILENT_AFTER_S) first--;

  const known = {};
  let heard = false;
  // In the order they were told: what came later was said knowing more.
  for (let i = first; inReach(i) && frags[i].start <= time + MAX_AGE_S; i++) {
    const record = records.get(keyOf(i));
    if (!record) continue;
    if (i <= here && time - (frags[i].start + record.last) <= SILENT_AFTER_S) heard = true;
    for (const [at, field, value] of record.changes) {
      if (frags[i].start + at <= time) known[field] = field === "clock" && value ? { value, from: frags[i].start } : value;
    }
  }
  if (!heard) return null;

  const { own = null, opponent = null, period = null } = known;
  // Without the time between the cameras a running clock would show the wrong second.
  const clock = known.clock && known.synced ? clockAt(known.clock.value, time - known.clock.from) : null;
  if (own === null && opponent === null && clock === null) return null;
  return { own, opponent, period, clock };
}

/** Counts like the board does: a whole second, or a hundredth, at a time. */
function clockAt([hundredths, direction, step, since], time) {
  const seconds = step < 100;
  if (direction === 0) return { hundredths, seconds };
  const unit = seconds ? 1 : 100;
  const steps = Math.floor(((time - since) * 100) / unit + 1e-6);
  return { hundredths: Math.max(0, hundredths + direction * unit * steps), seconds };
}

/** "7:31", and in the last minute "42.5". */
export function clockText(clock) {
  const { hundredths, seconds } = clock;
  if (seconds) return `${Math.floor(hundredths / 100)}.${Math.floor((hundredths % 100) / 10)}`;
  const whole = Math.floor(hundredths / 100);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/** The scoreboard as one sentence, for screen readers. */
export function spokenScoreboard(shown, teams) {
  const score = (n) => (n === null ? "okänt" : n);
  const parts = [`Ställning: ${teams.own} ${score(shown.own)}, ${teams.opponent} ${score(shown.opponent)}`];
  if (shown.period !== null) parts.push(`period ${shown.period}`);
  if (shown.clock) parts.push("matchklocka " + clockText(shown.clock));
  return parts.join(", ");
}

// Index cues once per playlist/data change. Keep the fragment objects, since
// hls.js can still adjust their starts as it aligns video timestamps.
export function resultCards(frags, records, manual, automatic) {
  const cues = [];
  const periods = new Set();
  let feed, first;
  for (const frag of frags) {
    const key = segmentKey(frag.uri);
    const next = feedOf(key);
    if (next !== feed) {
      feed = next;
      first = frag;
    }
    if (manual.has(key)) cues.push({ frag, feed, first, offset: 0 });
    if (!automatic) continue;
    for (const [offset, field, period] of records.get(key)?.changes ?? []) {
      // Every segment repeats the hall's current figures. A lost reading or a
      // resumed recording in the same period must not restart the card.
      if (field !== "period" || !Number.isInteger(period) || period < 1 || periods.has(period)) continue;
      periods.add(period);
      cues.push({ frag, feed, first, offset, period });
    }
  }

  return (time, shown) => {
    if (!shown || shown.own === null || shown.opponent === null) return false;
    const here = indexAt(frags, time);
    if (here < 0) return false;
    const now = feedOf(segmentKey(frags[here].uri));
    return cues.some(cue => {
      if (cue.feed !== now || (cue.period && cue.period !== shown.period)) return false;
      const start = Math.max(cue.first.start, cue.frag.start + cue.offset);
      return time >= start && time < start + 10;
    });
  };
}

/** Select a camera command on the shared match timeline, in milliseconds. */
export function manualCardAt(events, matchId, timeMs, interruptions = []) {
  if (!matchId || !Number.isFinite(timeMs) || timeMs < 0) return null;
  const seen = new Set();
  const valid = events.filter(event => {
    if (!event || event.version !== 1 || event.matchId !== matchId ||
        typeof event.id !== "string" || !event.id ||
        !Number.isFinite(event.matchTimeMs) || event.matchTimeMs < 0 ||
        !["show-panel", "show-scoreboard", "close"].includes(event.type) ||
        (event.type === "close" && (typeof event.targetId !== "string" || !event.targetId)) ||
        (event.type !== "close" && event.durationMs !== undefined && (!Number.isFinite(event.durationMs) || event.durationMs <= 0))) return false;
    if (seen.has(event.id)) return false;
    seen.add(event.id);
    return true;
  }).filter(event => event.matchTimeMs <= timeMs);
  const active = valid.filter(event => event.type !== "close")
    .sort((a, b) => b.matchTimeMs - a.matchTimeMs || b.id.localeCompare(a.id))[0];
  if (!active) return null;
  const since = active.matchTimeMs;
  if (timeMs >= since + (active.durationMs ?? 5000) || interruptions.some(time => time >= since && time <= timeMs)) return null;
  if (valid.some(event => event.type === "close" && event.targetId === active.id && event.matchTimeMs >= since)) return null;
  return active;
}

/** Qualify complete snapshots on the match timeline, in milliseconds. */
export function cameraScoreboardAt(readings, matchId, timeMs) {
  if (!matchId || !Number.isFinite(timeMs) || timeMs < 0) return { shown: null, safeScore: null };
  const ordered = readings.filter(r => r && r.matchId === matchId && Number.isFinite(r.timeMs) && r.timeMs >= 0 && r.timeMs <= timeMs).slice().sort((a, b) => a.timeMs - b.timeMs);
  let shown = null, safeScore = null, safeAt = null, lastGood = null, recovering = false, stableSince = null;
  const scoreValid = n => Number.isInteger(n) && n >= 0;
  for (const r of ordered) {
    if (lastGood !== null && r.timeMs - lastGood > 2000) {
      shown = null; recovering = true; stableSince = null;
    }
    const scores = scoreValid(r.own) && scoreValid(r.opponent);
    if (scores && r.synced === true) {
      safeScore = { own: r.own, opponent: r.opponent };
      safeAt = r.timeMs;
    }
    const complete = scores && r.synced === true && r.clock && Number.isFinite(r.clock.hundredths) && r.clock.hundredths >= 0 && typeof r.clock.seconds === 'boolean';
    if (!complete) {
      stableSince = null;
      if (shown && (!r.synced || !r.clock)) shown = { ...shown, clock: null };
      continue;
    }
    if (recovering) {
      if (stableSince === null) stableSince = r.timeMs;
      if (r.timeMs - stableSince >= 1000) recovering = false;
    }
    lastGood = r.timeMs;
    if (!recovering) shown = { own: r.own, opponent: r.opponent, period: r.period ?? null, clock: { ...r.clock } };
  }
  if (lastGood === null || timeMs - lastGood > 2000) shown = null;
  if (safeAt === null || timeMs - safeAt > 2000) safeScore = null;
  return { shown, safeScore };
}
