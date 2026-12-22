/**
 * A whole match through the real routes, with real video (#255): a broadcast
 * with a network drop and an app restarted on the way, the phone's own
 * recording of the same match with a pause and a hole, and one film out of it.
 *
 * Every picture says when it was filmed and by whom (recording-fakes.ts), so
 * what viewers get is read from the picture, not from what the server claims.
 *
 * Seconds into the match:
 *   phone      0────────────70  ‖pause‖  100────130   134─────160      172────200
 *   broadcast   4───30  50──70  ‖pause‖  103──127       137──────────────────197
 *               └ recording 1 ──────────────────┘       └ recording 2 ───────┘
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ADMIN, Platform } from "./film-fakes.js";
import {
  camera, filmBroadcast, phonePart, phoneRecording, recordingStorage, watchFiles, watchPlaylist, type FakeStorage, type Seen,
} from "./recording-fakes.js";
import { collectors, guestSpaces, pendingClips, recordings, streamMeta } from "../state.js";
import { gapSpans, clipStart, filmFragments } from "../../../web/modules/replay-film.js";
import { pauseSpans, type Fragment } from "../../../web/modules/replay-sponsor-rules.js";
import type { Film } from "../films.js";
import type { HighlightClip } from "../types.js";
import Fastify from "fastify";
import scoreboardRoutes from "../routes/scoreboard-routes.js";
import { scoreboardAt, matchTimeAt, segmentKey } from "../../../web/modules/scoreboard-rules.js";
import type { SegmentScoreboard } from "../scoreboard.js";
import { isPhoneSegment } from "../recording-timeline.js";

const T0 = Date.parse("2026-12-12T12:00:00.000Z");
/** From filmed to saved on the platform. */
const DELAY = 2;
const DAY = 24 * 3600;

class RealPlatform extends Platform {
  real: FakeStorage = recordingStorage();
  private pictures = new Map<string, Buffer>();

  constructor() {
    super();
    this.storage = this.real as never;
  }

  protected override picture(file: string): BodyInit {
    return new Uint8Array(this.pictures.get(file)!);
  }

  at(second: number): void {
    vi.setSystemTime(T0 + second * 1000);
  }

  /** The broadcast's picture from `from`, arriving as it does in a match. */
  async send(id: string, from: number, seconds: number): Promise<void> {
    const part = streamMeta.get(id)!.partNumber;
    const name = part > 1 ? `${id}_p${part}` : id;
    const feed = { from: 0, names: [] as string[] };
    this.feeds.set(name, feed);
    let end = from;
    for (const s of await filmBroadcast({ from, seconds })) {
      end += s.duration;
      this.at(end + DELAY);
      const file = `seg_${String(feed.names.length).padStart(5, "0")}.ts`;
      feed.names.push(file);
      this.pictures.set(file, s.data);
      await collectors.get(id)!.pollOnce();
    }
  }
}

const p = new RealPlatform();
let phone: ReturnType<typeof phoneRecording>;
let asPhone: { "x-device-token": string };
let one: string;
let two: string;
let matchId: string;
let before: { one: string; two: string; own: HighlightClip; guestMp4: Buffer };
const seen = {} as { film: Seen; content: Seen };
let film: Film;
let playlist: string;
let frags: Fragment[];

const iso = (s: number) => new Date(T0 + s * 1000).toISOString();
const rec = (path = "") => `/api/recordings${path}`;
const key = (name: string) => `uploads/${phone.manifest.recordingId}/${name}`;

/** The phone puts files where it is told to. */
async function upload(names: string[]): Promise<void> {
  const res = await p.call("POST", rec(`/${phone.manifest.recordingId}/upload-urls`), { files: names }, asPhone);
  expect(res.status).toBe(200);
  for (const [name, url] of Object.entries(res.body.urls as Record<string, string>)) {
    p.real.files.set(new URL(url).pathname.slice(1), phone.files.get(name)!);
  }
}

function fragments(text: string): Fragment[] {
  const out: Fragment[] = [];
  let start = 0;
  let duration = 0;
  let pdt: number | null = null;
  for (const line of text.split("\n")) {
    if (line.startsWith("#EXTINF:")) duration = parseFloat(line.slice(8));
    else if (line.startsWith("#EXT-X-PROGRAM-DATE-TIME:")) pdt = Date.parse(line.slice(25));
    else if (line && !line.startsWith("#")) {
      out.push({ start, duration, uri: line, pdt });
      start += duration;
      pdt = null;
    }
  }
  return out;
}

/** The film as a viewer's player gets it: the playlist from the API and the segments it names. */
async function watchFilm(text: string, skipPauses: boolean): Promise<Seen> {
  const files: [string, Buffer | string][] = [];
  const lines: string[] = [];
  let tags: string[] = [];
  for (const line of text.split("\n")) {
    if (!line || line.startsWith("#")) {
      tags.push(line);
      continue;
    }
    if (!(skipPauses && /\/pause\d+_/.test(line))) {
      const [, recording, file] = line.match(/^\/api\/media\/([^/]+)\/([^/]+)$/)!;
      const data = p.real.files.get(`${recording}/${file}`);
      if (!data) throw new Error(`${line} finns inte`);
      files.push([`${recording}-${file}`, data]);
      lines.push(...tags, `${recording}-${file}`);
    }
    tags = [];
  }
  return watchFiles([...files, ["film.m3u8", [...lines, ...tags].join("\n")]]);
}

const guestClips = async () => (await guestSpaces.list()).flatMap((s) => s.clips.map((c) => ({ ...c, space: s.id })));

beforeAll(async () => {
  await p.start(new Date(T0).toISOString());
  asPhone = camera(p.real, "cam-1");
}, 10_000);

afterAll(() => p.stop());

describe("a match with an interrupted broadcast and a local recording", () => {
  it("is broadcast in two recordings, with what is missing noted", async () => {
    matchId = await p.match();
    p.at(2);
    one = (await p.open({ name: "Läktaren", deviceId: "phone-1", matchId }, asPhone)).body.id;
    await p.send(one, 4, 26);
    await p.send(one, 50, 20); // the network was gone for 20 s
    const press = (id: string, clientId: string, s: number, team = "own") =>
      p.call("POST", `/api/streams/${id}/clip`, { clientId, timestamp: iso(s), team }, asPhone);
    expect((await press(one, "press-own", 20)).status).toBe(201);
    expect((await press(one, "press-guest", 60, "opponent")).status).toBe(201);
    expect((await press(one, "press-pending", 42)).status).toBe(202);

    await p.pause(one, { type: "period", at: iso(70) });
    p.at(100);
    await p.resume(one, { at: iso(100) });
    await p.send(one, 103, 24);
    const deleted = (await press(one, "press-deleted", 112)).body;
    expect(deleted.id).toBeTruthy();
    p.at(129.5);
    await p.end(one);

    // The app is restarted
    p.at(133);
    const again = (await p.open({ name: "Läktaren", deviceId: "phone-1", matchId }, asPhone)).body;
    two = again.id;
    expect(two).not.toBe(one);
    await p.send(two, 137, 60);
    p.at(200);
    await p.end(two);
    expect((await p.call("DELETE", `/api/clips/${deleted.id}`)).status).toBe(204);

    const [{ gaps, recordingIds, durationSeconds }] = (await p.call("GET", "/api/vod")).body as Film[];
    expect(recordingIds).toEqual([one, two]);
    expect(gaps!.map((g) => g.seconds)).toEqual([20, 10]);
    expect(durationSeconds).toBe(26 + 20 + 4 + 24 + 60);
    expect(await pendingClips.list()).toHaveLength(1);
    const [guest] = await guestClips();
    before = {
      one: p.real.files.get(`${one}/index.m3u8`)!.toString(),
      two: p.real.files.get(`${two}/index.m3u8`)!.toString(),
      own: p.real.clips.find((c) => c.clientId === "press-own")!,
      guestMp4: p.real.files.get(`guest/${guest.space}/${guest.id}.mp4`)!,
    };
  }, 60_000);

  it("needs the phone's recording, the highlights first", async () => {
    const parts = await Promise.all([
      phonePart({ from: 0, seconds: 70 }, "pause"),
      phonePart({ from: 100, seconds: 30 }, "away"),
      phonePart({ from: 134, seconds: 26 }, "space"),
      phonePart({ from: 172, seconds: 28 }),
    ]);
    const clip = (id: string, s: number, team: string, place?: [number, number]) =>
      ({ id, type: "clip", at: iso(s), team, label: null, ...(place && { part: place[0], offset: place[1] }) });
    p.at(205);
    phone = phoneRecording(T0, parts, {
      matchId,
      streamIds: [one, two],
      events: [
        { id: "l1", type: "live", at: iso(4), streamId: one },
        clip("press-own", 20, "own", [1, 20]),
        { id: "d1", type: "drop", at: iso(30) },
        clip("press-pending", 42, "own", [1, 42]),
        { id: "pi:boot:1", type: "piReading", at: iso(42), part: 1, offset: 42, piReading: {
          matchTimeMs: 42_000, home: 0, away: 8, period: 2, clockHundredths: 6100,
          clockDirection: 0, clockStep: 100, clockAgeMs: 0,
        } },
        { id: "pi-loss:1", type: "piLost", at: iso(43) },
        { id: "l2", type: "live", at: iso(50), streamId: one },
        clip("press-guest", 60, "opponent", [1, 60]),
        { id: "p1", type: "pause", at: iso(70), pauseType: "period" },
        { id: "r1", type: "resume", at: iso(100) },
        { id: "l3", type: "live", at: iso(103), streamId: one },
        clip("press-deleted", 112, "own", [2, 12]),
        { id: "l4", type: "live", at: iso(137), streamId: two },
        // Two that never got through to the platform at all
        clip("press-late-guest", 150, "opponent", [3, 16]),
        clip("press-in-hole", 166, "own"),
      ],
    });
    const res = await p.call("POST", rec(), phone.manifest, asPhone);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ state: "waiting", need: "all", streamId: one, receivedBytes: 0 });
    expect([...res.body.missing].sort()).toEqual([...phone.files.keys()].sort());
    // The pieces from 10 s before to 6 s after the presses at 20 and 42
    expect(res.body.missing.slice(0, 5)).toEqual(["p1/init.mp4", "p1/00002.m4s", "p1/00003.m4s", "p1/00004.m4s", "p1/00005.m4s"]);
  }, 60_000);

  it("gets its highlights before the rest is uploaded, and the replay is left alone", async () => {
    const { missing } = (await p.call("GET", rec(`/${phone.manifest.recordingId}`), undefined, asPhone)).body;
    const early = await p.call("POST", rec(`/${phone.manifest.recordingId}/complete`), { scope: "clips" }, asPhone);
    expect(early.status).toBe(409);
    expect(early.body.missing.length).toBeLessThan(missing.length);
    await upload(early.body.missing);

    expect((await p.call("POST", rec(`/${phone.manifest.recordingId}/complete`), { scope: "clips" }, asPhone)).status).toBe(202);
    await recordings.idle();

    expect(await pendingClips.list()).toEqual([]);
    const made = p.real.clips.find((c) => c.clientId === "press-pending")!;
    expect(made).toMatchObject({ streamId: one, createdAt: iso(42) });
    expect(p.real.files.get(`${one}/index.m3u8`)!.toString()).toBe(before.one);
    // The replay being watched has its marker where it had it
    expect(p.real.clips.find((c) => c.clientId === "press-own")!.startSegment).toBe(before.own.startSegment);
    const status = (await p.call("GET", rec(`/${phone.manifest.recordingId}`), undefined, asPhone)).body;
    expect(status.state).toBe("waiting");
    expect(status.receivedBytes).toBeGreaterThan(0);
  }, 60_000);

  it("is swapped when everything is there", async () => {
    const { missing } = (await p.call("GET", rec(`/${phone.manifest.recordingId}`), undefined, asPhone)).body;
    await upload(missing);
    const res = await p.call("POST", rec(`/${phone.manifest.recordingId}/complete`), { scope: "all" }, asPhone);
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({ state: "processing", missing: [] });
    await recordings.idle();
    expect((await p.call("GET", rec(`/${phone.manifest.recordingId}`), undefined, asPhone)).body).toMatchObject({ state: "done", need: "none", error: null });

    const films = (await p.call("GET", "/api/vod")).body as Film[];
    expect(films).toHaveLength(1);
    film = films[0];
    playlist = (await p.call("GET", `/api/vod/${two}/playlist.m3u8`)).body;
    frags = fragments(playlist);
    seen.film = await watchFilm(playlist, false);
    seen.content = await watchFilm(playlist, true);
  }, 120_000);

  it("shows the phone's timestamped score over the substituted picture", async () => {
    const app = Fastify();
    await app.register(scoreboardRoutes);
    try {
      const response = await app.inject({ url: `/api/vod/${two}/scoreboard`, headers: ADMIN });
      expect(response.statusCode).toBe(200);
      const records = new Map<string, SegmentScoreboard>(Object.entries(response.json().recordings as Record<string, SegmentScoreboard[]>)
        .flatMap(([id, segments]) => segments.map(segment => [`${id}/${segment.file}`, segment] as const)));
      const pictures = frags.flatMap(fragment => fragment.uri ? [{ ...fragment, uri: fragment.uri }] : []);
      const anchored = pictures.find(fragment => records.get(segmentKey(fragment.uri))
        ?.matchAnchors?.some(([, matchTime]) => matchTime === 42_000));
      expect(isPhoneSegment(anchored?.uri.split("/").at(-1) ?? "")).toBe(true);
      const record = records.get(segmentKey(anchored!.uri))!;
      const [offset] = record.matchAnchors!.find(([, time]) => time === 42_000)!;
      const time = anchored!.start + offset;
      expect(matchTimeAt(pictures, records, time + 0.001)).toBe(42_001);
      expect(scoreboardAt(pictures, records, time + 0.001)).toMatchObject({ own: 0, opponent: 8, period: 2 });
    } finally {
      await app.close();
    }
  });

  it("is one film without gaps, as long as it says", async () => {
    expect(film.recordingIds).toEqual([one, two]);
    expect(film.gaps).toBeUndefined();
    expect(film).not.toHaveProperty("localRecording");
    // 70 + the pause card + 30 + 26 + 12 from the broadcast + 28
    expect(Math.abs(film.durationSeconds! - 170)).toBeLessThanOrEqual(2);
    expect(frags.reduce((sum, f) => sum + f.duration, 0)).toBeCloseTo(film.durationSeconds!, -0.5);
    expect(playlist).not.toMatch(/DISCONTINUITY\n#EXT-X-DISCONTINUITY/);
    // Each stretch between two discontinuities decodes without a word. (Over
    // them, where players start afresh, ffmpeg does not: it counts packets on.)
    const stretches = playlist.split("#EXT-X-DISCONTINUITY\n");
    expect(stretches).toHaveLength(7);
    for (const stretch of stretches) {
      const seen = await watchFilm(`#EXTM3U\n#EXT-X-TARGETDURATION:4\n${stretch.replace(/#EXT-?X?-?(M3U|X-TARGETDURATION.*|X-ENDLIST)\n?/g, "")}\n#EXT-X-ENDLIST\n`, false);
      expect(seen.complaints).toBe("");
    }
    expect(Math.abs(seen.content.pictures.length / 30 - (film.durationSeconds! - 4))).toBeLessThan(1);
    expect(Math.abs(seen.content.soundSeconds - (film.durationSeconds! - 4))).toBeLessThan(1);
  });

  it("shows every moment once, in order, from the phone where it has any", () => {
    const { pictures } = seen.content;
    const jumps = pictures.slice(1).map((x, i) => ({ from: pictures[i].at, by: x.at - pictures[i].at })).filter((j) => Math.abs(j.by - 1 / 30) > 0.001);
    // The pause and the restarted app are what nobody filmed
    const holes = jumps.filter((j) => j.by > 2);
    expect(holes.map((j) => Math.round(j.from))).toEqual([70, 130]);
    // Elsewhere at most a moment is lost or seen twice, where the picture changes hands
    for (const j of jumps.filter((x) => !holes.includes(x))) expect(Math.abs(j.by)).toBeLessThan(1.5);
    expect(jumps.length).toBeLessThanOrEqual(4);
    const broadcast = pictures.filter((x) => x.by === "broadcast").map((x) => x.at);
    expect(Math.min(...broadcast)).toBeGreaterThan(158);
    expect(Math.max(...broadcast)).toBeLessThan(174);
    expect(pictures[0].at).toBe(0);
    expect(pictures.at(-1)!.at).toBeGreaterThan(199);
  });

  it("keeps its pause, where the website looks for it", () => {
    expect(film.pauses).toHaveLength(1);
    expect(film.pauses![0]).toMatchObject({ n: 1, type: "period" });
    const [span, ...others] = pauseSpans(frags, film.pauses!, film.id);
    expect(others).toEqual([]);
    expect(span.type).toBe("period");
    expect(Math.abs(span.start - 70)).toBeLessThan(0.5);
    expect(span.end - span.start).toBe(4);
    expect(gapSpans(frags, film.gaps, film.id)).toEqual([]);
  });

  it("has every highlight at its moment, and not the deleted one", async () => {
    const own = p.real.clips;
    expect(own.map((c) => c.clientId).sort()).toEqual(["press-in-hole", "press-own", "press-pending"]);
    expect(own.find((c) => c.clientId === "press-own")!.id).toBe(before.own.id);

    const named = filmFragments(frags, film.id);
    for (const [clientId, s, by] of [["press-own", 20, "phone"], ["press-pending", 42, "phone"], ["press-in-hole", 166, "broadcast"]] as const) {
      const clip = own.find((c) => c.clientId === clientId)!;
      const { pictures } = await watchFiles([["clip.mp4", p.real.files.get(`clips/${clip.streamId}/${clip.id}.mp4`)!]]);
      expect(pictures[0].at).toBeGreaterThan(s - 9);
      expect(pictures[0].at).toBeLessThan(s - 3);
      expect(pictures.at(-1)!.at).toBeGreaterThan(s + 1.5);
      expect(pictures.at(-1)!.at).toBeLessThan(s + 5);
      expect(pictures.every((x) => x.by === by)).toBe(true);
      // The same through its own playlist, which a shared link plays
      const manifest = p.real.files.get(`clips/${clip.streamId}/${clip.id}.m3u8`)!.toString();
      const shared = await watchPlaylist(p.real, clip.streamId, manifest);
      expect(shared.pictures.map((x) => x.at)).toEqual(pictures.map((x) => x.at));
      expect(p.real.files.has(`clips/${clip.streamId}/${clip.id}.jpg`)).toBe(true);

      // Tapping it in the replay starts where it starts
      const start = clipStart(clip, named)!;
      const there = frags.find((f) => f.start === start)!;
      expect(there.uri).toBe(`/api/media/${clip.streamId}/${clip.startSegment}`);
      // … also for a viewer whose list is from before the swap
      const old = clipStart({ ...clip, startSegment: "p1_seg_09999.ts" }, named)!;
      expect(Math.abs(old - start)).toBeLessThan(6);
    }
  }, 60_000);

  it("has the opponent's highlights in their space, which has its 14 days from the match", async () => {
    const guest = await guestClips();
    expect(guest.map((c) => c.clientId).sort()).toEqual(["press-guest", "press-late-guest"]);
    for (const [clientId, s] of [["press-guest", 60], ["press-late-guest", 150]] as const) {
      const clip = guest.find((c) => c.clientId === clientId)!;
      const { pictures } = await watchFiles([["clip.mp4", p.real.files.get(`guest/${clip.space}/${clip.id}.mp4`)!]]);
      expect(pictures.every((x) => x.by === "phone")).toBe(true);
      expect(pictures.some((x) => Math.abs(x.at - s) < 0.05)).toBe(true);
    }
    const [space, ...more] = await guestSpaces.list();
    expect(more).toEqual([]);
    expect(Math.abs(Date.parse(space.endedAt!) - (T0 + 200_000))).toBeLessThan(2_000);
  }, 60_000);

  it("lets a viewer finish the old replay, and cleans up after seven days", async () => {
    const left = (id: string, text: string) => text.split("\n").filter((l) => l && !l.startsWith("#") && p.real.files.has(`${id}/${l}`)).length;
    const all = (text: string) => text.split("\n").filter((l) => l && !l.startsWith("#")).length;
    expect(left(one, before.one)).toBe(all(before.one));
    expect(left(two, before.two)).toBe(all(before.two));

    p.at(6 * DAY);
    await recordings.sweep();
    expect(left(one, before.one)).toBe(all(before.one));
    expect(p.real.files.has(key("p1/00001.m4s"))).toBe(true);

    p.at(8 * DAY);
    await recordings.sweep();
    // Only the pause card is left of the first, and what fills the hole of the second
    expect(left(one, before.one)).toBe(1);
    expect(left(two, before.two)).toBeGreaterThanOrEqual(5);
    expect(left(two, before.two)).toBeLessThanOrEqual(8);
    expect([...p.real.files.keys()].filter((k) => k.startsWith("uploads/"))).toEqual([]);
    // Everything the film and the clips play is there
    const again = (await p.call("GET", `/api/vod/${one}/playlist.m3u8`)).body;
    expect((await watchFilm(again, false)).pictures.length).toBe(seen.film.pictures.length);
    for (const c of p.real.clips) await watchPlaylist(p.real, c.streamId, p.real.files.get(`clips/${c.streamId}/${c.id}.m3u8`)!.toString());
  }, 60_000);

  it("is gone altogether when the admin deletes it, and stays gone", async () => {
    expect((await p.call("DELETE", `/api/vod/${two}`, undefined, ADMIN)).status).toBe(204);
    const traces = () => [...p.real.files.keys()].filter((k) => [one, two, phone.manifest.recordingId].some((id) => k.includes(id)));
    expect(traces()).toEqual([]);
    expect(p.real.vods).toEqual([]);
    expect(p.real.clips).toEqual([]);

    expect((await p.call("GET", rec(`/${phone.manifest.recordingId}`), undefined, asPhone)).body).toMatchObject({ state: "deleted", need: "none", missing: [] });
    expect((await p.call("POST", rec(), phone.manifest, asPhone)).body.state).toBe("deleted");
    expect((await p.call("POST", rec(`/${phone.manifest.recordingId}/upload-urls`), { files: ["p1/init.mp4"] }, asPhone)).status).toBe(409);
    expect(traces()).toEqual([]);
    expect((await p.call("GET", "/api/admin/recordings")).body).toEqual([]);
    const kept = JSON.parse(p.real.files.get("config/recordings.json")!.toString());
    expect(JSON.stringify(kept)).not.toMatch(/Hemmalaget|Gästerna|Läktaren/);
  });
});
