/** A private broadcast has addresses of its own at Restreamer, and they are told to no one. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { restreamer, streamMeta } from "../state.js";
import { RestreamerClient } from "../restreamer.js";
import { restoreStreamMeta, resetStreamMetaRestore } from "../stream-meta-store.js";
import { newSecretNames, outputName } from "../viewer-app/secret-names.js";
import { ADMIN, BASE } from "./film-fakes.js";
import { ViewerPlatform } from "./viewer-fakes.js";

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never;

describe("what Restreamer is told", () => {
  const sent: { method: string; body: { input: { address: string }[]; output: { address: string; cleanup?: object[] }[] } }[] = [];
  beforeEach(() => {
    sent.length = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      if (url.includes("servicetoken")) return Response.json({ token: "t", expiry: Date.now() / 1000 + 3600 });
      sent.push({ method: init.method!, body: JSON.parse(String(init.body)) });
      return Response.json({});
    }));
  });
  afterEach(() => { vi.unstubAllGlobals(); });
  const client = new RestreamerClient("https://r.example", "pat", "rtmp.example:1935");

  it("has nothing of the id, a new name for every part, and is to delete the picture afterwards", async () => {
    const secret = newSecretNames();
    await client.createProcess("abcd1234", { secret });
    await client.switchPart("abcd1234", 2, secret);
    const outputs = sent.map(({ body }) => body.output[0].address);
    expect(new Set(outputs).size).toBe(2);
    for (const { body } of sent) {
      expect(body.input[0].address).toBe(`{rtmp,name=live/${secret.input}}`);
      expect(body.output[0].address).toMatch(/^\{memfs\}\/[0-9a-f]{32}\.m3u8$/);
      expect(JSON.stringify([body.input, body.output])).not.toContain("abcd1234");
      // Neither address tells the other
      expect(body.output[0].address).not.toContain(secret.input);
      const name = body.output[0].address.slice("{memfs}/".length, -".m3u8".length);
      expect(body.output[0].cleanup).toEqual([{ pattern: `memfs:/${name}*`, max_files: 0, max_file_age_seconds: 0, purge_on_delete: true }]);
    }
    expect(client.rtmpUrl("abcd1234", secret)).toBe(`rtmp://rtmp.example:1935/live/${secret.input}`);
  });

  it("is as before for everyone else", async () => {
    await client.createProcess("abcd1234");
    expect(sent[0].body.input[0].address).toBe("{rtmp,name=live/abcd1234}");
    expect(sent[0].body.output[0].address).toBe("{memfs}/abcd1234.m3u8");
    expect(sent[0].body.output[0].cleanup).toBeUndefined();
    expect(client.rtmpUrl("abcd1234")).toBe("rtmp://rtmp.example:1935/live/abcd1234");
  });
});

describe("on the platform", () => {
  let p: ViewerPlatform;
  let t: Awaited<ReturnType<ViewerPlatform["openTeam"]>>;
  beforeEach(async () => { p = new ViewerPlatform(); await p.start(); t = await p.openTeam(); });
  afterEach(() => p.stop());

  it("no answer has the picture's address, whoever asks and whatever the match is doing", async () => {
    const opened = await p.open({ name: "Match", matchId: t.matchId });
    const id = opened.body.id as string;
    const { secret } = streamMeta.get(id)!;
    const phone = await p.phone(t);
    const names = () => [secret!.output, ...[1, 2, 3].map((n) => outputName(id, n, secret))];
    const look = async () => {
      const team = await phone("/team");
      const live = team.body.broadcast;
      const answers = [
        team, ...(live?.revision ? [await phone(`/broadcasts/${live.id}/live/${live.revision}/index.m3u8`)] : []),
        ...(await Promise.all([ADMIN, {}].flatMap((h) => ["/api/streams", `/api/streams/${id}`, `/api/streams/${id}/live.m3u8`].map((u) => p.call("GET", u, undefined, h))))),
        await p.admin("GET", "/status"), await p.admin("GET", `/teams/${t.teamId}/matches`), await p.admin("GET", "/log"),
      ];
      const text = JSON.stringify(answers);
      for (const name of names()) expect(text).not.toContain(name);
      expect(text).not.toContain(secret!.input);
      expect(text).not.toContain("/memfs/");
    };
    expect(opened.body.rtmpUrl).toBe(`rtmp://rtmp.example.com/live/${secret!.input}`);
    for (const name of names()) expect(JSON.stringify(opened.body)).not.toContain(name);
    await look();
    await p.send(id, 10);
    await look();
    await p.pause(id);
    await look();
    const resumed = await p.resume(id);
    expect(JSON.stringify(resumed.body)).not.toContain(outputName(id, 2, secret));
    await p.send(id, 10);
    await look();
    await p.end(id);
    await look();
  });

  it("nothing is at the address the id would give", async () => {
    const id = await p.broadcast(t.matchId);
    await p.send(id, 10);
    expect((await fetch(`${BASE}/memfs/${id}.m3u8`)).status).toBe(404);
    expect(p.fetched.filter((u) => u.includes("/memfs/")).slice(0, -1).some((u) => u.includes(id))).toBe(false);
  });

  it("the names stand through a restart of the server, a return of the camera and a break", async () => {
    const id = await p.broadcast(t.matchId, { deviceId: "phone-1" });
    const { secret } = streamMeta.get(id)!;
    await p.settle();
    streamMeta.clear();
    resetStreamMetaRestore();
    await restoreStreamMeta(p.storage as never, log);
    expect(streamMeta.get(id)!.secret).toEqual(secret);
    p.processes.clear();
    const back = await p.open({ name: "Match", matchId: t.matchId, deviceId: "phone-1" });
    expect(back.body).toMatchObject({ id, resumed: true, rtmpUrl: `rtmp://rtmp.example.com/live/${secret!.input}` });
    expect(vi.mocked(restreamer.createProcess)).toHaveBeenLastCalledWith(id, expect.objectContaining({ secret }));
    await p.pause(id);
    await p.resume(id);
    expect(vi.mocked(restreamer.switchPart)).toHaveBeenLastCalledWith(id, 2, secret);
  });

  it("a match that turns out to be private when it starts has its names before the camera is told", async () => {
    const teamId = await p.team("Nya laget");
    const real = vi.mocked(restreamer.createProcess).getMockImplementation()!;
    vi.mocked(restreamer.createProcess).mockImplementationOnce(async (...args) => {
      await p.admin("PUT", `/teams/${teamId}/access`, { viewerAccess: "invitation" });
      return real(...args);
    });
    const open = await p.open({ name: "Match", team: "Nya laget", opponent: "Gästerna" });
    expect(vi.mocked(restreamer.createProcess).mock.calls[0][1]?.secret).toBeUndefined();
    const { secret, liveOnly } = streamMeta.get(open.body.id)!;
    expect(liveOnly).toBe(true);
    expect(open.body.rtmpUrl).toBe(`rtmp://rtmp.example.com/live/${secret!.input}`);
    expect(vi.mocked(restreamer.createProcess)).toHaveBeenLastCalledWith(open.body.id, expect.objectContaining({ secret }));
  });

  it("the club's admin can still watch, and nobody else", async () => {
    const id = await p.broadcast(t.matchId);
    await p.send(id, 10);
    const { body } = await p.call("GET", `/api/streams/${id}`, undefined, ADMIN);
    expect(body).toMatchObject({ hlsUrl: `/api/streams/${id}/live.m3u8` });
    expect(body.dvrUrl).toBeUndefined();
    const playlist = await p.app.inject({ url: body.hlsUrl, headers: ADMIN });
    expect(playlist.headers["cache-control"]).toBe("no-store");
    const segment = /^live\/[\w-]+\/\d+\.ts$/m.exec(playlist.body)![0];
    const picture = await p.app.inject({ url: `/api/streams/${id}/${segment}`, headers: ADMIN });
    expect(picture.statusCode).toBe(200);
    for (const url of [body.hlsUrl, `/api/streams/${id}/${segment}`]) expect((await p.app.inject({ url })).statusCode).toBe(404);
    await p.end(id);
    expect((await p.app.inject({ url: `/api/streams/${id}/${segment}`, headers: ADMIN })).statusCode).toBe(404);
  });

  it("a match open to all is as before", async () => {
    await p.team("Öppna laget");
    const { body } = await p.open({ name: "Match", team: "Öppna laget", opponent: "Gästerna" });
    expect(streamMeta.get(body.id)!.liveOnly).toBeUndefined();
    expect(streamMeta.get(body.id)!.secret).toBeUndefined();
    expect(body.hlsUrl).toBe(`${BASE}/memfs/${body.id}.m3u8`);
    expect(body.rtmpUrl).toBe(`rtmp://rtmp.example.com/live/${body.id}`);
  });
});
