/**
 * One film of one match and one camera, through the real routes with storage
 * and picture faked (#261, #263–#266): coming back to a match, another match
 * after a crash, two cameras, and a film of three recordings until it is deleted.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { recoverAfterRestart } from "../routes/streams.js";
import { RestreamerClient } from "../restreamer.js";
import { Platform, readPlaylist, ADMIN } from "./film-fakes.js";
import { collectors, deletedMarks, devices, pendingClips, restreamer, streamMeta } from "../state.js";
import { filmIdOf, filmPlaylist, filmRecordingIds, groupFilms } from "../films.js";

vi.mock("../mp4-converter.js", () => ({
  convertSegmentsToMp4: vi.fn(async () => Buffer.from("mp4")),
  extractThumbnail: vi.fn(async () => Buffer.from("jpg")),
  extractSegmentFrame: vi.fn(async () => Buffer.from("jpg")),
}));

let p: Platform;
beforeEach(async () => { p = new Platform(); await p.start(); });
afterEach(() => p.stop());

const CAMERA = { name: "Läktaren", deviceId: "phone-1" };

describe("confirmed graphic on stop", () => {
  it("still stops video when the graphic cannot be verified", async () => {
    const { body } = await p.open(CAMERA);
    await p.film(body.id, 20);
    expect((await p.call("DELETE", `/api/streams/${body.id}`, { graphic: { type: "final", reason: "confirmed" } })).status).toBe(204);
    expect(streamMeta.get(body.id)?.stoppedAt).toBeDefined();
  });
});

describe("coming back", () => {
  it("joins its stream after a crash, and the drop becomes a gap", async () => {
    const matchId = await p.match();
    const first = await p.open({ ...CAMERA, matchId });
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ partNumber: 1 });
    expect(first.body.resumed).toBeUndefined();
    const id = first.body.id;

    await p.film(id, 60);
    p.wait(120);
    const again = await p.open({ ...CAMERA, matchId, resumeStreamId: id });
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ id, resumed: true, partNumber: 1 });
    await p.film(id, 60, { restart: true });
    await p.end(id);

    const { body } = await p.call("GET", `/api/vod/${id}`);
    expect(body.recordingIds).toEqual([id]);
    expect(body.durationSeconds).toBe(120);
    expect(body.gaps).toEqual([{ before: "p1_r1_seg_00000.ts", seconds: 120, startedAt: expect.any(String) }]);
  });

  it("joins by the stream it names although the camera has another name now", async () => {
    const { body } = await p.open(CAMERA);
    const again = await p.open({ ...CAMERA, name: "Ny plats", resumeStreamId: body.id });
    expect(again.body).toMatchObject({ id: body.id, resumed: true });
  });

  it("joins as before when the request names no match, as an older app", async () => {
    const { body } = await p.open({ ...CAMERA, team: "Hemmalaget", opponent: "Gästerna" });
    expect((await p.open(CAMERA)).body.id).toBe(body.id);
  });

  it("compares typed names without regard to case or spaces", async () => {
    const { body } = await p.open({ ...CAMERA, team: "Hemmalaget", opponent: "Gästerna" });
    expect((await p.open({ ...CAMERA, team: " hemmalaget", opponent: "GÄSTERNA " })).body.id).toBe(body.id);
  });

  it("goes on in the next part when it comes back to a paused match", async () => {
    const { body } = await p.open(CAMERA);
    await p.film(body.id, 20);
    await p.pause(body.id);
    const again = await p.open({ ...CAMERA, resumeStreamId: body.id });
    expect(again.body).toMatchObject({ id: body.id, resumed: true, partNumber: 2 });
    expect(p.count).toEqual({ active: 1, paused: 0 });
  });

  describe("a stop or pause queued before the app restarted", () => {
    const open = async () => {
      const { body } = await p.open(CAMERA);
      await p.film(body.id, 20);
      return body.id as string;
    };

    it("does not end or pause the broadcast the camera has just come back to", async () => {
      const id = await open();
      const pressed = p.iso();
      p.wait(30);
      expect((await p.open({ ...CAMERA, resumeStreamId: id })).body).toMatchObject({ id, resumed: true });
      expect(await p.call("PATCH", `/api/streams/${id}/pause`, { type: "period", at: pressed })).toMatchObject({ status: 204 });
      expect(await p.call("DELETE", `/api/streams/${id}`, { at: pressed })).toMatchObject({ status: 204 });
      expect(streamMeta.get(id)).toMatchObject({ partNumber: 1 });
      expect(streamMeta.get(id)!.pausedAt).toBeUndefined();
      expect(streamMeta.get(id)!.stoppedAt).toBeUndefined();
    });

    it("is used when pressed after the camera came back, or without a readable time", async () => {
      const id = await open();
      expect((await p.call("PATCH", `/api/streams/${id}/pause`, { type: "period", at: "igår" })).status).toBe(200);
      expect((await p.call("PATCH", `/api/streams/${id}/resume`, {})).status).toBe(200);
      p.wait(5);
      expect((await p.pause(id, { type: "timeout", at: p.iso(-1000) })).status).toBe(200);
      p.wait(5);
      expect((await p.call("DELETE", `/api/streams/${id}`, { at: p.iso(-1000) })).status).toBe(204);
      expect(streamMeta.get(id)!.stoppedAt).toBeDefined();
    });

    it("ends it as today when no time comes with it", async () => {
      const id = await open();
      p.wait(30);
      await p.open({ ...CAMERA, resumeStreamId: id });
      await p.end(id);
      expect(streamMeta.get(id)!.stoppedAt).toBeDefined();
    });
  });

  it("never joins another camera's stream by its id", async () => {
    const { body } = await p.open(CAMERA);
    const other = await p.open({ name: "Läktaren", deviceId: "phone-2", resumeStreamId: body.id });
    expect(other.status).toBe(201);
    expect(other.body.id).not.toBe(body.id);
    expect(streamMeta.get(body.id)!.stoppedAt).toBeUndefined();
  });

  it("starts one stream when the same request is sent twice", async () => {
    const matchId = await p.match();
    const [a, b] = await Promise.all([p.open({ ...CAMERA, matchId }), p.open({ ...CAMERA, matchId })]);
    expect(a.body.id).toBe(b.body.id);
    expect(p.processes.size).toBe(1);
  });
});

describe("identifying a camera start (#307)", () => {
  it.each([-90, 90])("accepts only this start's presses with %i s of clock skew", async (offset) => {
    const { id, joinId } = (await p.open(CAMERA)).body;
    expect(joinId).toBeTruthy();
    await p.film(id, 20);
    const press = () => ({ at: p.iso(offset * 1000), joinId });
    expect((await p.pause(id, press())).status).toBe(200);
    const stale = press();
    p.wait(10);
    const again = (await p.open({ ...CAMERA, resumeStreamId: id })).body;
    expect(again.joinId).toBeTruthy();
    expect(again.joinId).not.toBe(joinId);
    expect((await p.pause(id, stale)).status).toBe(204);
    expect((await p.call("DELETE", `/api/streams/${id}`, stale)).status).toBe(204);
    expect(streamMeta.get(id)?.pausedAt).toBeUndefined();
    expect(streamMeta.get(id)?.stoppedAt).toBeUndefined();
    const current = { ...press(), joinId: again.joinId };
    expect((await p.pause(id, current)).status).toBe(200);
    expect((await p.resume(id, stale)).status).toBe(204);
    expect(streamMeta.get(id)?.pausedAt).toBeTruthy();
    expect((await p.call("DELETE", `/api/streams/${id}`, current)).status).toBe(204);
    expect(streamMeta.get(id)?.stoppedAt).toBeTruthy();
    expect(p.count).toEqual({ active: 0, paused: 0 });
  });
});

describe("the returning camera's receiver (#321)", () => {
  it.each([8, 20])("recreates a lost receiver and keeps all %i seconds before the break", async (before) => {
    const { id } = (await p.open(CAMERA)).body;
    await p.film(id, before);
    p.processes.delete(id);
    p.wait(60);
    const again = await p.open({ ...CAMERA, resumeStreamId: id });
    expect(again.body).toMatchObject({ id, resumed: true });
    expect(p.processes.has(id)).toBe(true);
    expect(p.count).toEqual({ active: 1, paused: 0 });
    await p.film(id, 20, { restart: true });
    await p.end(id);
    expect(readPlaylist(p.storage.files.get(`${id}/index.m3u8`)!).seconds).toBe(before + 20);
    expect(p.count).toEqual({ active: 0, paused: 0 });
  });

  it("recovers the checkpoint when a server restart lost both collector and receiver", async () => {
    const { id } = (await p.open(CAMERA)).body;
    await p.film(id, 20);
    await collectors.get(id)!.stop();
    collectors.delete(id);
    p.processes.delete(id);
    expect((await p.open({ ...CAMERA, resumeStreamId: id })).status).toBe(200);
    expect(collectors.get(id)?.isRunning()).toBe(true);
    await p.film(id, 10, { restart: true });
    await p.end(id);
    expect(readPlaylist(p.storage.files.get(`${id}/index.m3u8`)!).seconds).toBe(30);
  });

  it.each(["unreachable", "corrupt", "missing"])("keeps the original segments on a %s checkpoint and retries safely", async (cause) => {
    const { id, joinId } = (await p.open(CAMERA)).body;
    await p.film(id, 20);
    await collectors.get(id)!.stop();
    collectors.delete(id);
    p.processes.delete(id);
    const timelineKey = `${id}/p1.timeline.json`;
    const original = p.storage.files.get(timelineKey)!;
    const segmentKey = `${id}/p1_seg_00000.ts`;
    p.storage.files.set(segmentKey, "only copy");
    if (cause === "unreachable") {
      vi.spyOn(p.storage, "readFileIfExists").mockRejectedValueOnce(new Error("storage offline"));
    } else if (cause === "corrupt") p.storage.files.set(timelineKey, "[{}]");
    else p.storage.files.delete(timelineKey);
    expect(await p.open({ ...CAMERA, resumeStreamId: id })).toMatchObject({
      status: 409, body: { error: "restreamer_not_ready" },
    });
    expect(streamMeta.get(id)?.joinId).toBe(joinId);
    expect(collectors.has(id)).toBe(false);
    expect(p.processes.has(id)).toBe(false);

    p.storage.files.set(timelineKey, original);
    expect((await p.open({ ...CAMERA, resumeStreamId: id })).status).toBe(200);
    await p.film(id, 10, { restart: true });
    await p.end(id);
    expect(p.storage.files.get(segmentKey)).toBe("only copy");
    expect(readPlaylist(p.storage.files.get(`${id}/index.m3u8`)!).seconds).toBe(30);
  });

  it("retries a failed startup read without delaying a second camera", async () => {
    const a = (await p.open(CAMERA)).body.id;
    const b = (await p.open({ ...CAMERA, deviceId: "phone-2" })).body.id;
    for (const id of [a, b]) {
      await p.film(id, 8);
      await collectors.get(id)!.stop();
      collectors.delete(id);
    }
    vi.spyOn(p.storage, "readFileIfExists").mockRejectedValueOnce(new Error("storage offline"));
    vi.useFakeTimers({ toFake: ["Date", "setTimeout"] });
    try {
      for (const id of [a, b]) await recoverAfterRestart(id, streamMeta.get(id)!, p.app.log);
      expect(collectors.has(a)).toBe(false);
      expect(collectors.get(b)?.getSegmentTimeline()).toHaveLength(4);
      await vi.advanceTimersByTimeAsync(2000);
      expect(collectors.get(a)?.getSegmentTimeline()).toHaveLength(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it("recreates a lost paused receiver with the new part after a 404 from Restreamer", async () => {
    const { id } = (await p.open(CAMERA)).body;
    await p.pause(id);
    p.processes.delete(id);
    const receiver = new RestreamerClient("https://receiver.invalid", "", "");
    const original = fetch;
    const requests: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url.startsWith("https://receiver.invalid/")) {
        requests.push(init.method!);
        if (init.method === "PUT") return new Response("", { status: 404 });
        expect(String(init.body)).toContain(`${id}_p2.m3u8`);
        p.processes.add(id);
        return Response.json({});
      }
      if (init?.method === "POST") return Response.json({ token: "test", expiry: p.now / 1000 + 3600 });
      return original(url, init);
    });
    vi.mocked(restreamer.switchPart).mockImplementationOnce(receiver.switchPart.bind(receiver));
    expect((await p.open({ ...CAMERA, resumeStreamId: id })).status).toBe(200);
    expect(requests).toEqual(["PUT", "POST"]);
    expect(p.processes.has(id)).toBe(true);
    expect(collectors.get(id)?.getPartNumber()).toBe(2);
  });

  it("asks for a retry instead of recreating a receiver on a transient API failure", async () => {
    const { id, joinId } = (await p.open(CAMERA)).body;
    vi.mocked(restreamer.listManagedProcesses).mockRejectedValueOnce(new Error("offline"));
    const again = await p.open({ ...CAMERA, resumeStreamId: id });
    expect(again).toMatchObject({ status: 409, body: { error: "restreamer_not_ready" } });
    expect(streamMeta.get(id)?.joinId).toBe(joinId);
    expect(restreamer.createProcess).toHaveBeenCalledTimes(1);
    expect((await p.open({ ...CAMERA, resumeStreamId: id })).status).toBe(200);
    expect(restreamer.createProcess).toHaveBeenCalledTimes(1);
  });
});

/** Hold a single storage or Restreamer call while the camera makes its next request. */
function barrier() {
  let release!: () => void;
  let entered!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const started = new Promise<void>((resolve) => { entered = resolve; });
  return { started, release, async wait() { entered(); await pending; } };
}

describe("overlapping requests (#322, #323)", () => {
  it.each(["rejoin", "duplicate"])("saves one pause, including when a %s overtakes it", async (action) => {
    const { id } = (await p.open(CAMERA)).body;
    await p.film(id, 20);
    const gate = barrier();
    const collector = collectors.get(id)!;
    const pause = collector.pause.bind(collector);
    vi.spyOn(collector, "pause").mockImplementationOnce(async () => {
      await gate.wait();
      return pause();
    });
    const pending = p.pause(id);
    await gate.started;
    p.wait(16);
    if (action === "rejoin") {
      expect((await p.open({ ...CAMERA, resumeStreamId: id })).body).toMatchObject({ id, resumed: true });
    } else {
      expect((await p.pause(id)).body.error).toBe("already_paused");
      expect((await p.resume(id)).status).toBe(200);
    }
    gate.release();
    expect((await pending).status).toBe(200);
    expect(streamMeta.get(id)?.pauses).toHaveLength(1);
    expect(streamMeta.get(id)?.pausedAt).toBeUndefined();
    expect(collectors.get(id)?.getPartNumber()).toBe(2);
    expect(collectors.get(id)?.isRunning()).toBe(true);
    expect(p.count).toEqual({ active: 1, paused: 0 });
    await p.film(id, 10);
    await p.end(id);
    expect(p.count).toEqual({ active: 0, paused: 0 });
    expect(p.storage.files.get(`${id}/index.m3u8`)).toContain("p2_seg_00000.ts");
  });

  it.each(["success", "failure"])("does not undo a stop after a delayed switch reports %s", async (outcome) => {
    const { id } = (await p.open(CAMERA)).body;
    await p.film(id, 20);
    await p.pause(id);
    const gate = barrier();
    vi.mocked(restreamer.switchPart).mockImplementationOnce(async () => {
      await gate.wait();
      p.processes.add(id);
      if (outcome === "failure") throw new Error("reply lost");
      return "created" as const;
    });
    const resume = p.resume(id);
    await gate.started;
    await p.end(id);
    gate.release();
    expect((await resume).status).toBeGreaterThanOrEqual(400);
    expect(streamMeta.get(id)?.stoppedAt).toBeTruthy();
    expect(streamMeta.get(id)?.partNumber).toBe(1);
    expect(collectors.has(id)).toBe(false);
    expect(p.processes.has(id)).toBe(false);
    expect(p.count).toEqual({ active: 0, paused: 0 });
  });
});

describe("another match after a crash", () => {
  it("ends the old stream, counts it out, and starts a recording of its own", async () => {
    const one = await p.match("Gästerna");
    const two = await p.match("Bortalaget");
    const first = await p.open({ ...CAMERA, matchId: one });
    await p.film(first.body.id, 40);
    p.wait(60);

    const second = await p.open({ ...CAMERA, matchId: two, resumeStreamId: first.body.id });
    expect(second.status).toBe(201);
    expect(second.body.id).not.toBe(first.body.id);
    expect(second.body.resumed).toBeUndefined();
    expect(p.count).toEqual({ active: 1, paused: 0 });
    expect([...p.processes]).toEqual([second.body.id]);

    expect(p.storage.vod(first.body.id)).toMatchObject({ matchId: one, durationSeconds: 40, stoppedAt: expect.any(String) });
    expect(p.storage.vod(second.body.id)).toMatchObject({ matchId: two });
    expect(p.storage.vod(second.body.id).continues).toBeUndefined();
    expect(p.storage.files.has(`${first.body.id}/index.m3u8`)).toBe(true);
  });

  it("counts out a paused stream as paused", async () => {
    const first = await p.open({ ...CAMERA, team: "Hemmalaget", opponent: "Gästerna" });
    await p.film(first.body.id, 20);
    await p.pause(first.body.id);
    const second = await p.open({ ...CAMERA, team: "Hemmalaget", opponent: "Bortalaget" });
    expect(second.status).toBe(201);
    expect(p.count).toEqual({ active: 1, paused: 0 });
  });

  it("is listed as stopped although its process is still there for a moment", async () => {
    const { body } = await p.open(CAMERA);
    await p.film(body.id, 20);
    await p.end(body.id);
    p.processes.add(body.id);
    const list = (await p.call("GET", "/api/streams")).body;
    expect(list).toHaveLength(1);
    expect(list[0].status).toBe("stopped");
    expect(streamMeta.get(body.id)!.stoppedAt).toBeTruthy();
  });
});

describe("two cameras with the same name", () => {
  it("on the same match become two films, in one match", async () => {
    const matchId = await p.match();
    const a = (await p.open({ name: "Kamera", deviceId: "phone-a", matchId })).body.id;
    const b = (await p.open({ name: "Kamera", deviceId: "phone-b", matchId })).body.id;
    expect(a).not.toBe(b);
    for (const id of [a, b]) { await p.film(id, 20); await p.end(id); }
    // And a goes on after its stream was ended
    p.wait(60);
    const c = (await p.open({ name: "Kamera", deviceId: "phone-a", matchId })).body.id;
    await p.film(c, 20);
    await p.end(c);

    expect(p.storage.vod(c).continues).toBe(a);
    const list = (await p.call("GET", "/api/vod")).body;
    expect(list.map((f: { recordingIds: string[] }) => f.recordingIds).sort()).toEqual([[a, c], [b]].sort());
    const match = (await p.call("GET", `/api/matches/${matchId}`)).body;
    expect(match.recordingIds).toEqual([a, b]);
    expect(match.status).toBe("ended");
  });

  it("that are paired are told apart by the pairing, whatever the phone calls itself", async () => {
    const pair = async () => {
      const { code } = devices.createPairingCode();
      return (await devices.pair(code, "Kamera"))!;
    };
    const [a, b] = [await pair(), await pair()];
    const matchId = await p.match();
    const start = (token: string, deviceId: string) => p.open({ name: "Kamera", deviceId, matchId }, { "x-device-token": token });
    const first = (await start(a.token, "x")).body.id;
    const second = (await start(b.token, "y")).body.id;
    expect(first).not.toBe(second);
    expect(p.storage.vod(first).cameraId).toBe(a.device.id);
    expect(p.storage.vod(second).cameraId).toBe(b.device.id);
    expect(p.storage.vod(second).continues).toBeUndefined();
  });
});

describe("a film of three recordings", () => {
  let matchId: string;
  let ids: string[];

  beforeEach(async () => {
    matchId = await p.match();
    ids = [];
    const start = async () => {
      const res = await p.open({ ...CAMERA, matchId, ...(ids.length && { resumeStreamId: ids.at(-1) }) });
      expect(res.status).toBe(201);
      ids.push(res.body.id);
      return res.body.id as string;
    };

    // One period and a pause, a clip in each recording, one with a drop in it
    let id = await start();
    await p.film(id, 40);
    expect((await p.call("POST", `/api/streams/${id}/clip`, { clientId: "press-0001", timestamp: p.iso(-12_000) })).status).toBe(201);
    await p.pause(id);
    p.wait(600);
    await p.resume(id);
    p.wait(4);
    await p.film(id, 20);
    await p.end(id);

    p.wait(180);
    id = await start();
    await p.film(id, 30);
    p.wait(40);
    await p.film(id, 30, { restart: true });
    await p.end(id);

    p.wait(60);
    id = await start();
    await p.film(id, 30);
    expect((await p.call("POST", `/api/streams/${id}/clip`, { clientId: "press-0003", timestamp: p.iso(-12_000) })).status).toBe(201);
    await p.end(id);
  });

  it("is one in the list, with the whole film's length, pauses and gaps", async () => {
    const list = (await p.call("GET", "/api/vod")).body;
    expect(list).toHaveLength(1);
    const [film] = list;
    expect(film).toMatchObject({ id: ids[0], recordingIds: ids, matchId });
    expect(film.cameraId).toBeUndefined();
    expect(film.durationSeconds).toBe(40 + 4 + 20 + 60 + 30);
    expect(film.pauses).toEqual([{ n: 1, type: "period", at: expect.any(String), resumedAt: expect.any(String) }]);
    expect(film.gaps.map((g: { before: string; recording?: string; seconds: number }) => [g.recording, g.before, g.seconds])).toEqual([
      [ids[1], "p1_seg_00000.ts", 180],
      [ids[1], "p1_r1_seg_00000.ts", 40],
      [ids[2], "p1_seg_00000.ts", 60],
    ]);
    expect(film.cover.source).toBe("highlight");
  });

  it("plays in full by any recording's id, each segment from its own recording", async () => {
    const texts = [];
    for (const id of ids) texts.push((await p.call("GET", `/api/vod/${id}/playlist.m3u8`)).body as string);
    expect(new Set(texts).size).toBe(1);

    const film = readPlaylist(texts[0]);
    expect(film.seconds).toBe(154);
    expect(film.doubled).toBe(false);
    expect(film.breaks).toHaveLength(5); // before and after the pause, two new recordings, one restart
    expect(texts[0].match(/#EXT-X-ENDLIST/g)).toHaveLength(1);
    expect(texts[0].match(/#EXTM3U/g)).toHaveLength(1);
    const starts = ids.map((id) => film.uris.findIndex((u) => u.startsWith(`/api/media/${id}/`)));
    expect(starts).toEqual([0, 31, 61]);
    for (const uri of film.uris) expect(p.storage.files.has(uri.replace("/api/media/", ""))).toBe(true);
    // Only made when it is served: the stored files are each recording's own
    expect(p.storage.files.get(`${ids[0]}/index.m3u8`)).not.toContain(ids[1]);
  });

  it("has one result, one cover and one name, whichever recording they are set on", async () => {
    await p.call("PUT", `/api/vod/${ids[2]}/result`, { home: 61, away: 58 });
    const [chosen] = p.storage.clips.filter((c) => c.streamId === ids[2]);
    expect((await p.call("PUT", `/api/vod/${ids[1]}/cover`, { clipId: chosen.id })).body.cover.source).toBe("chosen");
    await p.call("PUT", `/api/vod/${ids[1]}`, { location: "Sporthallen" });

    for (const id of ids) {
      const { body } = await p.call("GET", `/api/vod/${id}`);
      expect(body).toMatchObject({ id: ids[0], location: "Sporthallen", result: { home: 61, away: 58 }, cover: { source: "chosen" } });
    }
    expect((await p.call("GET", `/api/matches/${matchId}`)).body).toMatchObject({ result: { home: 61, away: 58 }, recordingIds: [ids[0]] });
    expect((await p.call("DELETE", `/api/vod/${ids[1]}/result`)).status).toBe(204);
    expect((await p.call("GET", `/api/vod/${ids[0]}`)).body.result).toBeUndefined();
  });

  it("is one row in the storage view, with all its files and clips", async () => {
    const { body } = await p.call("GET", "/api/admin/storage");
    expect(body.vodCount).toBe(1);
    expect(body.vods[0].sizeBytes).toBe(300);
    expect(body.vods[0].clips).toHaveLength(2);
    expect(body.orphanClips).toEqual([]);
  });

  it("offers the clips of every recording for the MVP", async () => {
    const { body } = await p.call("GET", `/api/admin/matches/${matchId}/clips`);
    expect(body.length ?? body.clips.length).toBe(2);
  });

  it("is deleted as one, with nothing left, and nothing can bring it back", async () => {
    await pendingClips.add({ clientId: "press-wait", streamId: ids[1], team: "own", pressedAt: p.iso(), createdAt: p.iso() });
    expect(p.storage.traces(ids).length).toBeGreaterThan(50);

    expect((await p.call("DELETE", `/api/vod/${ids[1]}`)).status).toBe(204);
    await p.settle();

    expect(p.storage.traces(ids)).toEqual([]);
    expect(await pendingClips.list()).toEqual([]);
    for (const id of ids) {
      expect(await deletedMarks.has("stream", id)).toBe(true);
      expect((await p.call("GET", `/api/vod/${id}`)).status).toBe(404);
      const press = await p.call("POST", `/api/streams/${id}/clip`, { clientId: `press-late-${id}`, timestamp: p.iso(-60_000) });
      expect(press.status).toBe(410);
    }
    expect((await p.call("GET", "/api/admin/deletions")).body).toMatchObject([{ what: "match", id: ids[0], clips: 2 }]);
    expect((await p.call("GET", `/api/matches/${matchId}`)).body.recordingIds).toEqual([]);
  });

  it("cannot be deleted while the camera goes on filming it", async () => {
    const { body } = await p.open({ ...CAMERA, matchId });
    expect((await p.call("GET", "/api/vod")).body).toEqual([]);
    expect((await p.call("GET", `/api/matches/${matchId}`)).body.status).toBe("live");
    expect((await p.call("DELETE", `/api/vod/${ids[0]}`)).status).toBe(409);
    await p.film(body.id, 20);
    await p.end(body.id);
    expect((await p.call("GET", "/api/vod")).body).toHaveLength(1);
    expect((await p.call("DELETE", `/api/vod/${ids[0]}`)).status).toBe(204);
  });

  it("can be looked up by other modules", async () => {
    expect(await filmRecordingIds(ids[2])).toEqual(ids);
    expect(await filmIdOf(ids[2])).toBe(ids[0]);
    expect(await filmRecordingIds("unknown")).toEqual(["unknown"]);
  });
});

describe("a film whose parts are not all there", () => {
  it("works when the first recording got no picture", async () => {
    const matchId = await p.match();
    const a = (await p.open({ ...CAMERA, matchId })).body.id;
    p.wait(60);
    await p.end(a);
    const b = (await p.open({ ...CAMERA, matchId })).body.id;
    await p.film(b, 30);
    await p.end(b);

    const list = (await p.call("GET", "/api/vod")).body;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: a, durationSeconds: 30, recordingIds: [a, b] });
    expect(list[0].gaps).toBeUndefined();
    const film = readPlaylist((await p.call("GET", `/api/vod/${a}/playlist.m3u8`)).body);
    expect(film).toMatchObject({ seconds: 30, breaks: [] });
  });

  it("shows the pause card when the app was closed in a pause and the stream ended", async () => {
    const matchId = await p.match();
    const a = (await p.open({ ...CAMERA, matchId })).body.id;
    await p.film(a, 20);
    await p.pause(a);
    p.wait(1200);
    await p.end(a);
    const b = (await p.open({ ...CAMERA, matchId })).body.id;
    await p.film(b, 20);
    await p.end(b);

    const { body } = await p.call("GET", `/api/vod/${b}`);
    expect(body.gaps).toBeUndefined();
    expect(body.durationSeconds).toBe(44);
    const film = readPlaylist((await p.call("GET", `/api/vod/${b}/playlist.m3u8`)).body);
    expect(film.seconds).toBe(44);
    expect(film.uris[10]).toBe(`/api/media/${a}/pause1_seg_00000.ts`);
    expect(film.breaks).toEqual([10, 11]);
  });

  it("starts a film of its own after twelve hours", async () => {
    const matchId = await p.match();
    const a = (await p.open({ ...CAMERA, matchId })).body.id;
    await p.film(a, 20);
    await p.end(a);
    p.wait(12 * 3600);
    const b = (await p.open({ ...CAMERA, matchId })).body.id;
    expect(p.storage.vod(b).continues).toBeUndefined();
  });

  it("leaves recordings from before films as they were", async () => {
    const old = {
      id: "old1", matchTitle: "Hemmalaget vs Gästerna", location: "", homeTeam: "Hemmalaget", awayTeam: "Gästerna", matchDate: "2026-11-01",
      cameraName: "A", hlsUrl: "/api/vod/old1/playlist.m3u8", createdAt: "2026-11-01T10:00:00.000Z", stoppedAt: "2026-11-01T11:00:00.000Z", durationSeconds: 3600,
    };
    p.storage.vods = [old, { ...old, id: "old2" }];
    p.storage.files.set("old1/index.m3u8", "#EXTM3U\n#EXTINF:2.0,\np1_a.ts\n#EXT-X-ENDLIST\n");
    expect(groupFilms(p.storage.vods)).toHaveLength(2);
    const list = (await p.call("GET", "/api/vod")).body;
    expect(list.map((f: object) => f)).toMatchObject([{ ...old, recordingIds: ["old1"] }, { id: "old2" }]);
    expect((await p.call("GET", "/api/vod/old1/playlist.m3u8", undefined, ADMIN)).body).toContain("/api/media/old1/p1_a.ts");
    expect(await filmPlaylist([{ id: "old2" }])).toBeNull();
  });
});
