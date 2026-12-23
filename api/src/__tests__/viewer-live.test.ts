/** The live picture as the viewer app gets it (kontrakt-v1 section 3). */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { streamMeta } from "../state.js";
import { ViewerPlatform } from "./viewer-fakes.js";

let p: ViewerPlatform;
let t: Awaited<ReturnType<ViewerPlatform["openTeam"]>>;
let phone: Awaited<ReturnType<ViewerPlatform["phone"]>>;
beforeEach(async () => {
  p = new ViewerPlatform();
  await p.start();
  t = await p.openTeam();
  phone = await p.phone(t);
});
afterEach(() => p.stop());

const now = async () => (await phone("/team")).body.broadcast;
const live = (b: { id: string; revision: string }) => `/broadcasts/${b.id}/live/${b.revision}`;

describe("the state", () => {
  it("follows the match: waiting, live, break, live, timeout, interrupted, ended, gone", async () => {
    expect(await now()).toBeNull();
    const id = await p.broadcast(t.matchId);
    expect(await now()).toMatchObject({ state: "waiting", revision: null });
    await p.send(id, 10);
    const first = await now();
    expect(first).toMatchObject({ state: "live", period: 1, match: { opponent: "Gästerna", date: "2026-12-12", time: "14:00", timeZone: "Europe/Stockholm" } });
    await p.pause(id);
    expect(await now()).toMatchObject({ id: first.id, state: "period_break", revision: null });
    expect((await phone(`${live(first)}/index.m3u8`)).status).toBe(404);
    await p.resume(id);
    expect((await now()).state).toBe("waiting");
    await p.send(id, 10);
    const second = await now();
    expect(second).toMatchObject({ id: first.id, state: "live" });
    expect(second.revision).not.toBe(first.revision);
    await p.pause(id, { type: "timeout" });
    expect((await now()).state).toBe("timeout");
    await p.resume(id);
    await p.send(id, 10);
    p.wait(20);
    expect(await now()).toMatchObject({ state: "interrupted", revision: null });
    await p.end(id);
    expect(await now()).toMatchObject({ id: first.id, state: "ended", revision: null });
    expect((await phone("/team")).body.schedule).toEqual([]);
    p.wait(601);
    expect((await phone(`/broadcasts/${first.id}`)).status).not.toBe(200);
  });

  it("needs new picture to be live, whatever Restreamer says", async () => {
    const id = await p.broadcast(t.matchId);
    await p.send(id, 10);
    expect((await now()).state).toBe("live");
    p.wait(11);
    expect((await now()).state).toBe("live");
    p.wait(2);
    expect((await now()).state).toBe("interrupted");
    await p.send(id, 2);
    expect((await now()).state).toBe("live");
  });

  it("gets a new revision when ffmpeg starts over, and the old one is gone", async () => {
    const id = await p.broadcast(t.matchId);
    await p.send(id, 20);
    const before = await now();
    await p.send(id, 6, { restart: true });
    const after = await now();
    expect(after).toMatchObject({ id: before.id, state: "live" });
    expect(after.revision).not.toBe(before.revision);
    expect((await phone(`${live(before)}/index.m3u8`)).status).toBe(404);
    expect((await phone(`${live(before)}/8.ts`)).status).toBe(404);
    expect((await phone(`${live(after)}/index.m3u8`)).status).toBe(200);
  });

  it("is one match from two cameras: the oldest with picture, kept, and over when both are", async () => {
    const one = await p.broadcast(t.matchId);
    p.wait(5);
    const two = await p.broadcast(t.matchId, { name: "Andra" });
    await p.send(two, 10);
    const first = await now();
    expect(first.state).toBe("live");
    await p.send(one, 4);
    await p.send(two, 4);
    expect((await now()).revision).toBe(first.revision);
    p.wait(8);
    await p.send(one, 6);
    const other = await now();
    expect(other).toMatchObject({ id: first.id, state: "live" });
    expect(other.revision).not.toBe(first.revision);
    await p.end(one);
    expect((await now()).state).not.toBe("ended");
    await p.end(two);
    expect((await now()).state).toBe("ended");
  });

  it("is unknown when nobody can say", async () => {
    const { restreamer } = await import("../state.js");
    await p.broadcast(t.matchId);
    p.wait(4);
    (restreamer as { listManagedProcesses: unknown }).listManagedProcesses = async () => { throw new Error("down"); };
    expect((await phone("/team")).body.broadcastKnown).toBe(false);
  });
});

describe("the playlist", () => {
  it("names nothing of Restreamer's, and never ends by itself", async () => {
    const id = await p.broadcast(t.matchId);
    await p.send(id, 20);
    const serve = (p as unknown as { serve: (u: string) => Response }).serve.bind(p);
    (p as unknown as { serve: unknown }).serve = (url: string, init?: RequestInit) => {
      const res = (serve as (u: string, i?: RequestInit) => Response)(url, init);
      if (!url.endsWith(".m3u8")) return res;
      return { ok: true, status: 200, text: async () => `${await res.text()}\nhttp://169.254.169.254/secret.ts\n#EXT-X-KEY:METHOD=NONE,URI="${url}"\n#EXT-X-ENDLIST\n` } as Response;
    };
    p.wait(2);
    const b = await now();
    const { body } = await phone(`${live(b)}/index.m3u8`);
    expect(body).toMatch(/^#EXTM3U\n/);
    expect(body).not.toContain("ENDLIST");
    expect(body).not.toContain(id);
    expect(body).not.toMatch(/http|KEY/);
    const names = body.split("\n").filter((l: string) => l && !l.startsWith("#"));
    expect(names).toEqual(["4.ts", "5.ts", "6.ts", "7.ts", "8.ts", "9.ts", "10.ts"]);
    const segment = await phone(`${live(b)}/4.ts`);
    expect(segment.status).toBe(200);
    expect(segment.body).toMatch(/^picture /);
    // An address outside Restreamer is never fetched, nor a name that was not listed
    for (const bad of ["10.ts", "99.ts", "..%2f..%2fapi.ts", `${id}.m3u8`, "http%3A%2F%2Fexample.com%2Fa.ts"]) {
      expect((await phone(`${live(b)}/${bad}`)).status, bad).toBe(404);
    }
    expect(p.fetched.join()).not.toContain("169.254");
    expect(JSON.stringify(b)).not.toContain(id);
  });

  it("asks Restreamer once however many watch", async () => {
    const id = await p.broadcast(t.matchId);
    await p.send(id, 12);
    const b = await now();
    p.wait(2);
    p.fetched = [];
    await Promise.all(Array.from({ length: 40 }, () => phone(`${live(b)}/index.m3u8`)));
    await Promise.all(Array.from({ length: 40 }, () => phone(`${live(b)}/3.ts`)));
    expect(p.fetched.filter((u) => u.endsWith(".m3u8"))).toHaveLength(1);
    expect(p.fetched.filter((u) => u.endsWith(".ts"))).toHaveLength(1);
  });

  it("is never kept by anyone on the way", async () => {
    const id = await p.broadcast(t.matchId);
    await p.send(id, 12);
    const b = await now();
    const { body } = await p.join(t);
    for (const file of ["index.m3u8", "3.ts"]) {
      const res = await p.app.inject({ url: `/api/viewer/v1${live(b)}/${file}`, headers: { authorization: `Bearer ${body.grant}` } });
      expect(res.headers["cache-control"]).toBe("no-store");
    }
  });
});

it("can be decided for a broadcast that is in no schedule", async () => {
  const id = await p.broadcast(t.matchId);
  // As when the schedule could not be written
  delete streamMeta.get(id)!.matchId;
  await p.send(id, 10);
  expect(await now()).toBeNull();
  const [row] = (await p.admin("GET", `/teams/${t.teamId}/matches`)).body;
  expect(row).toMatchObject({ live: true, shown: false, date: null, opponent: "Gästerna" });
  expect((await p.admin("PUT", `/matches/${row.id}/sharing`, { viewerSharing: "allowed" })).status).toBe(200);
  expect((await now()).state).toBe("live");
  expect((await p.admin("GET", "/status")).body.teams.find((x: { id: string }) => x.id === t.teamId).onAir).toBe(true);
});
