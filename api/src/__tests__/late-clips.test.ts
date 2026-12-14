/**
 * Highlights, pauses and results that arrive late (#267, #268), through the
 * real routes. What matters: a press gives the clip of its own moment however
 * late it comes, the same press never two, and nothing deleted comes back.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Platform } from "./film-fakes.js";
import { clipsByStream, deletedMarks, guestSpaces, pendingClips, streamMeta } from "../state.js";
import { resolvePendingOf, retryLivePending } from "../late-clips.js";
import { segmentsAt } from "../clip-service.js";
import { GUEST_RETENTION_MS } from "../guest-spaces.js";
import { createAdminToken } from "../auth.js";
import type { TimelinePart } from "../gaps.js";

vi.mock("../mp4-converter.js", () => ({
  convertSegmentsToMp4: vi.fn(async () => Buffer.from("mp4")),
  extractThumbnail: vi.fn(async () => Buffer.from("jpg")),
  extractSegmentFrame: vi.fn(async () => Buffer.from("jpg")),
}));

const log = { info() {}, warn() {}, error() {}, debug() {} } as never;
let p: Platform;
let id: string;
let matchId: string;

beforeEach(async () => {
  p = new Platform();
  await p.start();
  matchId = await p.match();
  id = (await p.open({ name: "Läktaren", deviceId: "phone-1", matchId })).body.id;
});
afterEach(() => p.stop());

const press = (clientId: string, timestamp: string, more: object = {}) =>
  p.call("POST", `/api/streams/${id}/clip`, { clientId, timestamp, ...more });
/** The segments a clip plays. */
const segmentsOf = (clip: { id: string; streamId: string }) =>
  p.storage.files.get(`clips/${clip.streamId}/${clip.id}.m3u8`)!.split("\n").filter((l) => l.includes(".ts"));

describe("choosing the segments", () => {
  const T0 = 1_000_000_000_000;
  const part = (from: number, count: number, fields: Partial<TimelinePart> = {}): TimelinePart => ({
    recording: "a", n: 1, pauseCard: false,
    segments: Array.from({ length: count }, (_, i) => ({ filename: `s_${String(i).padStart(5, "0")}.ts`, duration: 2, savedAt: T0 + (from + (i + 1) * 2) * 1000 })),
    ...fields,
  });
  const names = (parts: TimelinePart[], s: number) => segmentsAt(parts, T0 + s * 1000)?.segments.map((x) => x.filename);

  it("ends with the first segment saved two seconds after the press, eight seconds long", () => {
    expect(names([part(0, 50)], 40)).toEqual(["s_00017.ts", "s_00018.ts", "s_00019.ts", "s_00020.ts"]);
  });

  it("waits for that segment while the stream is on", () => {
    expect(names([part(0, 20)], 39)).toBeUndefined();
    expect(names([part(0, 20, { endedAt: T0 + 41_000 })], 39)).toHaveLength(4);
  });

  it("never reaches back over a pause or a gap", () => {
    const second = part(600, 20, { n: 2 });
    expect(names([part(0, 20, { pausedAt: T0 + 41_000, endedAt: T0 + 41_000, pauseCard: true }), second], 601)).toEqual(["s_00000.ts", "s_00001.ts"]);

    const torn = part(0, 20);
    torn.segments.push(...part(100, 20).segments.map((s) => ({ ...s, filename: `r1_${s.filename}` })));
    expect(names([torn], 102)).toEqual(["r1_s_00000.ts", "r1_s_00001.ts"]);
  });

  it("has nothing from the middle of a gap or a pause", () => {
    const torn = part(0, 20);
    torn.segments.push(...part(100, 20).segments.map((s) => ({ ...s, filename: `r1_${s.filename}` })));
    expect(names([torn], 70)).toBeUndefined();
  });
});

describe("a press with an id of its own", () => {
  it("gives the same clip five minutes late as at once", async () => {
    await p.film(id, 60);
    const pressedAt = p.iso();
    const pressedNow = press("press-now", pressedAt);
    await new Promise((r) => setTimeout(r, 50));
    await p.film(id, 4); // the picture of the press arrives
    const now = await pressedNow;
    expect(now.status).toBe(201);
    expect(now.body).toMatchObject({ clientId: "press-now", pressedAt, createdAt: pressedAt, team: "own", durationSeconds: 8 });
    await p.film(id, 300);

    // The very same press, had it not got through
    p.storage.clips.length = 0;
    const late = await press("press-late", pressedAt);
    expect(late.status).toBe(201);
    expect(late.body.startSegment).toBe(now.body.startSegment);
    expect(segmentsOf(late.body)).toEqual(segmentsOf(now.body));
  }, 15_000);

  it("is cut from storage when the match is over, and forgotten by the server", async () => {
    await p.film(id, 60);
    const pressedAt = p.iso(-30_000);
    await p.end(id);
    p.wait(3600);
    streamMeta.clear();
    clipsByStream.clear();

    const res = await press("press-0001", pressedAt, { label: "Fin passning" });
    expect(res.status).toBe(201);
    expect(segmentsOf(res.body)).toEqual([12, 13, 14, 15].map((n) => `p1_seg_000${n}.ts`));
    expect(p.storage.clips).toMatchObject([{ clientId: "press-0001", label: "Fin passning", createdAt: pressedAt }]);
  });

  it("is cut from the recording that has its moment, whichever it was sent to", async () => {
    await p.film(id, 40);
    const pressedAt = p.iso(-20_000);
    await p.end(id);
    p.wait(60);
    const first = id;
    id = (await p.open({ name: "Läktaren", deviceId: "phone-1", matchId })).body.id;
    await p.film(id, 20);
    const res = await press("press-0001", pressedAt);
    expect(res.status).toBe(201);
    expect(res.body.streamId).toBe(first);
  });

  it("answers the same press with the same clip, also when two arrive at once", async () => {
    await p.film(id, 60);
    const at = p.iso(-20_000);
    const answers = await Promise.all([press("press-0001", at), press("press-0001", at), press("press-0001", at)]);
    expect(answers.map((a) => a.status).sort()).toEqual([200, 200, 201]);
    expect(new Set(answers.map((a) => a.body.id)).size).toBe(1);
    expect(p.storage.clips).toHaveLength(1);
    expect((await press("press-0001", at)).status).toBe(200);
  });

  it("makes one clip for the opponent too", async () => {
    await p.film(id, 60);
    const at = p.iso(-20_000);
    const [a, b] = await Promise.all([press("press-0001", at, { team: "opponent" }), press("press-0001", at, { team: "opponent" })]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    expect(a.body).toMatchObject({ team: "opponent", streamId: id, clientId: "press-0001", hlsUrl: expect.any(String) });
    const [space] = await guestSpaces.list();
    expect(space.clips).toHaveLength(1);
    expect(p.storage.clips).toEqual([]);
  });

  it("counts five seconds between presses, not arrivals", async () => {
    await p.film(id, 60);
    const [a, b] = await Promise.all([press("press-0001", p.iso(-40_000)), press("press-0002", p.iso(-20_000))]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect((await press("press-0003", p.iso(-18_000))).status).toBe(429);
    const close = await Promise.all([press("press-0004", p.iso(-30_000)), press("press-0005", p.iso(-29_000))]);
    expect(close.map((c) => c.status)).toEqual([201, 429]);
  });

  it("says no to what is no id, no time and no match", async () => {
    expect((await press("x", p.iso())).status).toBe(400);
    expect((await press("press-0001", "igår")).status).toBe(400);
    const none = await p.call("POST", "/api/streams/unknown1/clip", { clientId: "press-0001", timestamp: p.iso() });
    expect(none.status).toBe(404);
  });
});

describe("a press without picture", () => {
  it("waits, unseen, and becomes a clip when the picture turns up", async () => {
    await p.film(id, 40);
    p.wait(30);
    const pressedAt = p.iso();
    p.wait(60); // the camera sends the press before it connects again
    const res = await press("press-0001", pressedAt);
    expect(res).toMatchObject({ status: 202, body: { pending: true, clientId: "press-0001" } });
    expect((await press("press-0001", pressedAt)).status).toBe(202);
    expect(await pendingClips.list()).toHaveLength(1);
    expect((await p.call("GET", "/api/clips")).body).toEqual([]);
    expect((await p.call("GET", `/api/streams/${id}/clips`)).body).toEqual([]);

    // The stream goes on, but that moment is still missing
    await p.film(id, 20, { restart: true });
    await retryLivePending(log);
    expect(await pendingClips.list()).toHaveLength(1);
    await p.end(id);
    expect(await pendingClips.list()).toHaveLength(1);
    expect(p.storage.clips).toEqual([]);
  });

  it("is made by the retry while the stream is on, when the picture was only late", async () => {
    await p.film(id, 40);
    p.wait(40);
    const pressedAt = p.iso(-20_000);
    expect((await press("press-0001", pressedAt)).status).toBe(202);
    // What the stream had waiting comes all at once
    const timeline = JSON.parse(p.storage.files.get(`${id}/p1.timeline.json`)!);
    expect(timeline).toHaveLength(20);
    const { collectors } = await import("../state.js");
    const order = (collectors.get(id) as unknown as { segmentOrder: object[] }).segmentOrder;
    for (let i = 20; i < 40; i++) order.push({ filename: `seg_000${i}.ts`, duration: 2, savedAt: p.now });
    for (let i = 20; i < 40; i++) p.storage.files.set(`${id}/p1_seg_000${i}.ts`, "picture");

    await retryLivePending(log);
    expect(await pendingClips.list()).toEqual([]);
    expect(p.storage.clips).toMatchObject([{ clientId: "press-0001", pressedAt }]);
    expect((await press("press-0001", pressedAt)).status).toBe(200);
  });

  it("is made when the match stops, if the last picture shows it", async () => {
    await p.film(id, 40);
    p.wait(1);
    await pendingClips.add({ clientId: "press-0001", streamId: id, team: "own", pressedAt: p.iso(), createdAt: p.iso() });
    await p.end(id);
    expect(p.storage.clips).toHaveLength(1);
    expect(await pendingClips.list()).toEqual([]);
  });
});

describe("what has been deleted", () => {
  it("does not come back: a clip", async () => {
    await p.film(id, 60);
    const at = p.iso(-20_000);
    const clip = (await press("press-0001", at)).body;
    const admin = { "x-admin-token": createAdminToken() };
    expect((await p.call("DELETE", `/api/clips/${clip.id}`, undefined, admin)).status).toBe(204);
    expect((await press("press-0001", at)).status).toBe(410);
    expect(p.storage.clips).toEqual([]);
  });

  it("does not come back: a guest clip", async () => {
    await p.film(id, 60);
    const at = p.iso(-20_000);
    const clip = (await press("press-0001", at, { team: "opponent" })).body;
    expect((await p.call("DELETE", `/api/admin/guest-spaces/${clip.guestSpaceId}/clips/${clip.id}`)).status).toBe(204);
    expect((await press("press-0001", at, { team: "opponent" })).status).toBe(410);
  });

  it("does not come back: a highlight that was waiting", async () => {
    await p.film(id, 40);
    await p.end(id);
    await pendingClips.add({ clientId: "press-0001", streamId: id, team: "own", pressedAt: p.iso(-20_000), createdAt: p.iso() });
    await deletedMarks.mark("clip", ["press-0001"]);
    await resolvePendingOf(id, log);
    expect(await pendingClips.list()).toEqual([]);
    expect(p.storage.clips).toEqual([]);
  });

  it("does not open a guest space again after its fourteen days, nor restart them", async () => {
    await p.film(id, 60);
    const at = p.iso(-40_000);
    await p.end(id);
    const endedAt = p.storage.vod(id).stoppedAt;
    p.wait(3600);
    expect((await press("press-0001", at, { team: "opponent" })).status).toBe(201);
    expect((await guestSpaces.list())[0].endedAt).toBe(endedAt);
    p.wait(GUEST_RETENTION_MS / 1000);
    expect((await press("press-0002", p.iso(-GUEST_RETENTION_MS - 3_620_000), { team: "opponent" })).status).toBe(410);
  });
});

describe("pauses and results that arrive late", () => {
  it("keeps when the buttons were pressed, so a pause on a dead network is no gap", async () => {
    await p.film(id, 40);
    const pausedAt = p.iso(1_000);
    p.wait(301);
    const resumedAt = p.iso();
    p.wait(20);
    expect((await p.pause(id, { type: "timeout", at: pausedAt })).body).toMatchObject({ pausedAt, pauseType: "timeout" });
    expect((await p.resume(id, { at: resumedAt })).status).toBe(200);
    p.wait(4);
    await p.film(id, 20);
    await p.end(id);
    const { body } = await p.call("GET", `/api/vod/${id}`);
    expect(body.pauses).toEqual([{ n: 1, type: "timeout", at: pausedAt, resumedAt }]);
    // Only what passed from the resume until picture came
    expect(body.gaps).toEqual([{ before: "p2_seg_00000.ts", seconds: 24, startedAt: resumedAt }]);
  });

  it("takes an impossible time as the nearest possible, and no time as now", async () => {
    await p.film(id, 40);
    expect((await p.pause(id, { at: p.iso(60_000) })).body.pausedAt).toBe(p.iso());
    p.wait(10);
    await p.resume(id, { at: "2020-01-01T00:00:00.000Z" });
    const [first] = streamMeta.get(id)!.pauses!;
    expect(first.resumedAt).toBe(first.at);
    p.wait(10);
    expect((await p.pause(id, { at: "nonsens" })).body.pausedAt).toBe(p.iso());
  });

  describe("the result", () => {
    let token: string;
    beforeEach(async () => {
      const { devices } = await import("../state.js");
      token = (await devices.pair(devices.createPairingCode().code, "Kamera"))!.token;
      await p.film(id, 40);
      await p.end(id);
    });
    const report = (body: object) => p.call("PUT", `/api/vod/${id}/result`, body, { "x-device-token": token });

    it("counts the 24 hours to when it was told", async () => {
      const at = p.iso(60_000);
      p.wait(48 * 3600);
      expect((await report({ home: 61, away: 58 })).status).toBe(403);
      expect((await report({ home: 61, away: 58, at })).status).toBe(200);
      expect(p.storage.vod(id).result).toEqual({ home: 61, away: 58, setBy: "camera", setAt: at });
    });

    it("never overwrites what the admin has set since", async () => {
      const at = p.iso();
      p.wait(600);
      await p.call("PUT", `/api/vod/${id}/result`, { home: 62, away: 58 });
      p.wait(600);
      const late = await report({ home: 61, away: 58, at });
      expect(late).toMatchObject({ status: 200, body: { home: 62, away: 58, setBy: "admin" } });
      expect(p.storage.vod(id).result).toMatchObject({ home: 62, setBy: "admin" });
    });
  });
});
