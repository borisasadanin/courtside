// === A match that is not sent live (#300, #301) ===
//
// `notLive` on a match is set by the admin beforehand, or by a camera that
// films without sending. Until the match has a replay or is live after all,
// the viewers are told that it is put up afterwards.
//
// `restLater` is for one that was sent live in part: the camera stopped sending
// and went on filming. The API says so until the whole match has been put up,
// for at most two weeks. An older API never does.
//
// Rules only, with no DOM and no requests, so the API's test suite can run
// them (api/src/__tests__/not-live.test.ts).

export const NOT_LIVE_TEXT = "Matchen sänds inte live. Den läggs upp efter matchen.";

export const REST_LATER_TEXT = "Sändningen är avslutad. Hela matchen läggs upp efteråt.";

/** How long after the match the viewers are still told to wait for it (days). */
const WAIT_DAYS = 14;

/** Whether the match is to be put up afterwards, and has not been yet. */
export function comesLater(match) {
  return Boolean(match?.notLive) && match.status === "planned" && !(match.recordingIds?.length > 0);
}

/** Whether the match is no longer sent, and more of it is put up than what was. */
export function restComesLater(match) {
  return match?.restLater === true && match.status === "ended";
}

/**
 * Whether a viewer would look for the match's replay by now: it has begun,
 * or its day is over, and there is no replay yet. `at` is the device's time.
 * After two weeks nothing is coming, and the match is left out.
 */
export function awaitingReplay(match, at = new Date()) {
  if (!comesLater(match)) return false;
  const start = new Date(`${match.date}T${match.time || "00:00"}:00`);
  const since = at - start;
  return since >= 0 && since < WAIT_DAYS * 86400000;
}
