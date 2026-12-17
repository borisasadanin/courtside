# Interruptions and local recording: how camera and platform talk

Epic #255. This is the contract between the camera app, the backend and the
website. Change it here first, then in the code.

The rules it serves:

- A match filmed by one camera is **one** film, also when the app was restarted.
  Two cameras are never mixed.
- A highlight is cut at the moment the star was pressed, however late the press
  arrives. The same press never makes two clips.
- The phone keeps the match as small pieces. After the match it uploads them, the
  ones with highlights first, and the platform swaps the replay and the clips for
  the better ones. Nothing is uploaded twice.
- The local recording is a spare: nothing about it may disturb the broadcast.
- Old camera apps keep working. Every new field is optional, both ways.

`GET /health` lists what a platform can do: `"late-clips"`, `"match-resume"`,
`"recordings"`. The app offers nothing the platform does not list.

## 1. Starting and coming back (#261, #262, #264)

`POST /api/streams` as before, plus:

| Field | Meaning |
|---|---|
| `resumeStreamId` | "Fortsätt matchen": go back to this stream if it is still on |

A camera that comes back joins its stream only when the match is the same:
`matchId` equal when both have one, otherwise the typed team names equal
(trimmed, case-insensitive) when typed. A request naming no match at all joins
as before. For another match, the old stream is ended first and a new one made.

The answer has `resumed: true` when it is the same stream, and `partNumber`.
When `resumeStreamId` has already been ended, a new stream is made for the same
match, and the recordings are chained (below).

### One film out of several recordings (#264–#266)

`VodEntry` gets:

| Field | Meaning |
|---|---|
| `cameraId` | The paired device's id, else `app:<deviceId>`. Absent on old recordings |
| `continues` | Id of the **first** recording of the film. Only on recordings after the first |
| `gaps` | `[{ before, recording?, seconds, startedAt }]`, see below |

A recording is chained when an earlier one has the same `matchId` and
`cameraId` and was created within the last 12 hours.

The public API speaks of films. `GET /api/vod` lists only first recordings, with
`durationSeconds`, `pauses`, `gaps` and `result` of the whole film, and
`recordingIds: string[]` in order. Any recording's id works in
`GET /api/vod/:id` and `GET /api/vod/:id/playlist.m3u8`; they answer for the film.
In the playlist each segment points at its own recording:
`/api/media/<recordingId>/<file>`. File names may be the same in two recordings,
so `pauses[]`, `gaps[]` (`recording`, left out for the first recording) and clips
(`streamId`) say which recording they mean. Deleting a film deletes every part.

### Gaps (#263, #270)

Picture missing for at least 5 seconds that was not a pause. `before` is the file
name of the first segment after the gap, `seconds` how long is missing, rounded.
The player shows the gap on the time line and "Avbrott, cirka 3 minuter saknas"
for a few seconds when playback passes it. Nothing is burnt into the video.

A stop (`DELETE /api/streams/:id`) or pause (`PATCH …/pause`) from the camera's queue
carries `{ "at": "…" }`, when it was pressed. One pressed before the camera last started or
came back to the stream is answered `204` and not used, so a queued stop from before an app
restart never ends the broadcast that has just resumed. Without `at`, or one that cannot be
read, it is used as before.

## 2. Highlights, pauses and results that arrive late (#267, #268)

`POST /api/streams/:id/clip` takes `clientId` (the press's own UUID) with
`timestamp`, `team` and `label`.

| Answer | Meaning |
|---|---|
| `201` + clip | Made. The same `clientId` again answers `200` with the same clip |
| `202 { pending: true, clientId }` | Saved, waiting for the picture. The camera is done |
| `404` / `410` | No such match, or the match or clip was deleted. Do not try again |

With `clientId` the call also works after the stream has stopped. "One clip per
five seconds" is counted between presses, not arrivals. Without `clientId`
everything is as before.

The clip ends at the first segment saved at least 2 s after the press and is
about 8 s long, which is what a press during the broadcast always gave. When
there is no picture from then, the highlight is pending; viewers never see it.
It becomes a clip when the picture arrives (with the local recording, at the
latest). `HighlightClip` keeps `clientId` and `pressedAt`.

`PATCH /api/streams/:id/pause` and `/resume` take `at` (ISO): when the button was
pressed. `PUT /api/vod/:id/result` takes `at` too; the 24-hour limit is then
counted to `at`, and a result set by the admin is never overwritten by a late one.

The camera sends what it has queued in order, and before it reconnects.

## 3. The local recording

### On the phone

One **recording** per match and camera, with **parts**: a new part starts after a
pause, after the app was away, and when camera or quality changes. A part is one
fragmented MP4 (H.264 + AAC, key frame every 2 s) cut into **pieces** of about 10 s:
`p<part>/init.mp4`, `p<part>/00001.m4s`, `p<part>/00002.m4s` …
Time inside a part starts near 0 and is continuous across its pieces.

### The manifest

Sent as JSON. All times are the phone's clock, ISO 8601 with milliseconds.

```jsonc
{
  "version": 1,
  "recordingId": "uuid, lower case",
  "sentAt": "…",                 // to correct for a phone clock that is off
  "final": true,                 // false while the match is still being filmed
  "mode": "live",                // or "local": nothing was broadcast
  "streamIds": ["ab12cd34"],     // every stream of the match, in order; [] when local
  "matchId": "…",                // when picked from the schedule
  "cameraName": "Boris",
  "team": "…", "opponent": "…",  // as typed or from the schedule
  "matchDate": "2026-12-14",
  "startedAt": "…", "endedAt": "…",
  "parts": [{
    "n": 1,
    "startedAt": "…",            // the moment of the part's time 0
    "quality": "high",           // low | medium | high
    "bitrate": 5000000,
    "initBytes": 812,
    "pieces": [{ "n": 1, "start": 0.0, "duration": 10.0, "bytes": 6400000 }],
    "ended": "pause"             // pause | away | camera | quality | space | off | stop | crash
  }],
  "events": [
    { "id": "uuid", "type": "clip", "at": "…", "part": 1, "offset": 754.2, "team": "own", "label": null },
    { "id": "uuid", "type": "pause", "at": "…", "pauseType": "period" },
    { "id": "uuid", "type": "resume", "at": "…" },
    { "id": "uuid", "type": "result", "at": "…", "home": 61, "away": 58 },
    { "id": "uuid", "type": "live", "at": "…", "streamId": "ab12cd34" },   // sending started or came back
    { "id": "uuid", "type": "drop", "at": "…" },                             // sending was lost
    { "id": "uuid", "type": "reduced", "at": "…" }                           // the network forced the quality down
  ],
  "liveQuality": "low"           // null when local
}
```

A clip event's `id` is the `clientId` the same press used. `part`/`offset` are
left out when nothing was being recorded at that moment.

### Uploading (#285–#288)

All with the camera's token. Only the camera that first sent a recording may touch it.

**`POST /api/recordings`** with the manifest. Can be sent again any time, and must be
sent with `final: true` when the match is over. The answer, also that of
**`GET /api/recordings/:id`**:

```jsonc
{
  "recordingId": "…",
  "state": "waiting",      // see below
  "need": "all",           // "all" | "none"; "none" only for a final manifest
  "missing": ["p1/init.mp4", "p1/00001.m4s"],  // not in storage, highlights' pieces first
  "streamId": "ab12cd34",  // null until a local recording has one
  "receivedBytes": 0, "totalBytes": 0,
  "error": null
}
```

| `state` | Meaning | The phone |
|---|---|---|
| `waiting` | Pieces are missing | Uploads |
| `processing` | All are there, being made into a replay | Waits, keeps the files |
| `done` | The replay is swapped | Deletes the files |
| `not_needed` | The broadcast was whole and as good | Deletes the files |
| `failed` | Something went wrong, `error` says what in Swedish | Keeps the files |
| `deleted` | The admin has deleted the match | Keeps the files, tells the photographer |

The answer to `POST /api/recordings` also has `"manifestAccepted": true | false`: whether
the platform has what this manifest says. An older platform does not send it. `false` is
not an error and comes with `200`; `state` says what applies instead. The same manifest
again answers `true` and changes nothing.

**A late answer to "Vilken match är det?", or a late result.** While the state is `waiting`
or `failed` the newest manifest replaces the one before. When it is `processing`, `done` or
`not_needed` only which match it was (`matchId`, `matchDate`, `team`, `opponent`) and the
`result` events can still change. Send the whole manifest again, `final: true`, with
the same parts and other events, also after the files have been deleted.

- A recording without `streamIds` is moved to the match: the replay, its highlights, its MVP
  and the opponent's space. Another opponent's space gets a new code, so a code already given
  out stops showing them. A match made for the recording disappears when nothing is left on
  it. One the admin entered stays.
- For a recording with `streamIds` the stream decides. Its manifest is accepted, for the result's
  sake, but the replay stays on its match.
- The result is set unless a newer one is there, whoever set it. `at` decides. The 24-hour
  limit does not apply here. A result that is no longer in the manifest is not taken away.
- `false` is answered when the match is deleted, when the new `matchId` has been removed from
  the schedule, when parts or other events differ, when a manifest that is not final comes after the
  final one, and when its `sentAt` is up to 10 minutes older than the newest's.

`need` is `all` when any of this holds: nothing was broadcast; the stream has a gap;
an event says `drop` or `reduced`; a highlight is pending; the recording is of
better quality than the broadcast; or the platform cannot tell.

**`POST /api/recordings/:id/upload-urls`** `{ "files": ["p1/init.mp4", …] }`, at most 200 →
`{ "contentType": "video/mp4", "expiresAt": "…", "urls": { "p1/init.mp4": "https://…" } }`.
The phone PUTs each file there with exactly that Content-Type. URLs last 24 hours.

**`POST /api/recordings/:id/complete`** `{ "scope": "clips" | "all" }`. `clips`: the pieces
around the highlights are up, so make those clips now. `all`: everything is up. Answers as
above with `202`, or `409` with `missing` filled in when something is not there
or has the wrong size. Safe to repeat.

Refusals the camera must tell apart: `409 not_final` (`complete` before the final manifest:
send it and try again), `409 not_waiting` (addresses asked for when nothing is to be
uploaded: read the status), `403 not_yours` (another pairing's recording: keep the files,
do not try again by itself) and `429 too_many` (100 unfinished recordings: later). A
recording is only ever answered `deleted` when a deletion was noted. A stream the platform
merely does not know is no reason for a phone to throw away what may be the only copy.

A match removed from the schedule counts as deleted for a recording with its `matchId` and
no `streamIds`. One that was broadcast is deleted by its recordings, as before.

`failed` does not always mean that the old replay is still there. When pieces could not be
read and the broadcast has no picture in their place, the new replay is shown if it has more
of the match, and the answer is still `failed`, never `done`: the phone may have the only
copy. A new `complete` tries those pieces again.

`complete {scope: "clips"}` for a `local` recording answers `202`, but its highlights are
made with the replay. `POST /clip` with a `clientId` answers `429 too_fast` for a press less
than 5 s from another: it is refused for good.

### Making it into a replay (#289–#292, #298)

Pieces live under `uploads/<recordingId>/`. One recording is processed at a time,
one piece at a time, without re-encoding, into the 2-second `.ts` segments every
replay consists of. A restart carries on where it was.

- Clips are remade at `offset` with the **same id and file names**, so shared links show
  the better one. The same for the opponent's clips. A clip, match or guest space that was
  deleted or has expired is never brought back.
- The new replay is built beside the old one, checked (nothing missing, length, sound) and
  then swapped by writing one file. If the check fails the old one stays. Where the local
  recording has a hole the broadcast's segments are used. A recording of the film that the
  phone has nothing of is left as it is.
- While something is being broadcast the work rests three quarters of the time, so a match
  can take a few hours.
- The old replay and the uploaded pieces are deleted 7 days after the swap. An upload
  nobody has touched for 30 days is deleted.
- A `local` recording gets a `VodEntry` like any other when it is ready, dated by the
  match. Without `matchId` it lands on the match of that day with those teams.

### What the admin sees (#295)

`GET /api/admin/recordings` (admin):
`[{ recordingId, streamId, matchId, homeTeam, awayTeam, matchDate, cameraName, mode, state, need, receivedBytes, totalBytes, updatedAt, error, swapped? }]`.
`swapped: true` comes with `failed` when the new replay is shown all the same.
Ones that are `done` or `not_needed` are listed for 7 days.

## 4. "Läggs upp efteråt" (#300, #301)

A match in the schedule can be marked `notLive: true`: "Matchen sänds inte live. Den läggs
upp efter matchen."

- The admin sets it on the match (`notLive` in the match form's create and update).
- The camera sets it when it films without broadcasting: **`PUT /api/broadcast/recording-only`**
  `{ "on": true, "matchId"?: "…", "team"?: "…", "opponent"?: "…" }` → `{ "matchId": "…" }`.
  Without `matchId` the match of today with those teams is found or made.

`MatchSummary` has `notLive`, and the text goes away once the match has a replay or is live.

**"Sluta sända, fortsätt spela in"**: the camera sends the same `PUT` when the stream has
ended. A match in `GET /api/matches` then has `restLater: true` while its `status` is `ended`,
and viewers read "Sändningen är avslutad. Hela matchen läggs upp efteråt." It goes away when

- the replay has been made from a phone's recording, or the recording was `not_needed`,
- that camera broadcasts the match again, or sends `"on": false`,
- the replay is deleted, or 14 days have passed.

It is only said when the camera that sent the `PUT` has broadcast the match itself.

## 5. Copies outside the app (#283)

A paired camera has `allowCopies` (default false). The admin sets it when pairing
(`POST /api/devices/pairing-code`, `POST /api/devices/invites`: `allowCopies`) or later
(`PATCH /api/devices/:id`: `name` and/or `allowCopies`).
The camera reads it from the pairing answer and from **`GET /api/devices/self`** →
`{ id, name, allowCopies }`.
