/** What the club's website says of a private team, route by route (kontrakt-v1 section 4). */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { config } from "../config.js";
import { createAdminToken, createAdminViewerToken, createViewerToken } from "../auth.js";
import { guestSpaces, initServices, oscManager, recordings, restreamer, streamMeta, teams } from "../state.js";
import { healthStreamCount } from "../viewer-app/privacy.js";
import { ADMIN } from "./film-fakes.js";
import { ViewerPlatform } from "./viewer-fakes.js";

let p: ViewerPlatform;
let filmed: string, clip: string, matchId: string, teamId: string, live: string, guest: { id: string; code: string; clip: string };
let open: { stream: string; match: string; clip: string };

/** A match filmed and cut before the team became private, one on now, and another team's beside them. */
beforeEach(async () => {
  p = new ViewerPlatform();
  await p.start();
  teamId = await p.team("Hemmalaget");
  await p.team("Andralaget");
  matchId = await p.match();
  filmed = await p.broadcast(matchId);
  await p.film(filmed, 30);
  await p.end(filmed);
  clip = "privclip";
  await p.storage.addClipEntry(clipOf(clip, filmed));
  p.storage.files.set(`clips/${filmed}/${clip}.m3u8`, "#EXTM3U\n");
  const match = { streamId: filmed, matchId, homeTeam: "Hemmalaget", awayTeam: "Gästerna", matchDate: "2026-12-12" };
  const space = await guestSpaces.addClip(match as never, await guestSpaces.spaceIdFor(filmed, matchId), clipOf("guestclip", filmed));
  guest = { id: space.id, code: space.code, clip: "guestclip" };

  open = { stream: await p.broadcast(undefined, { team: "Andralaget", opponent: "Bortalaget" }), match: "", clip: "openclip" };
  await p.film(open.stream, 30);
  open.match = p.storage.vods.find((v) => v.id === open.stream)!.matchId!;
  await p.end(open.stream);
  await p.storage.addClipEntry(clipOf(open.clip, open.stream));
  p.storage.files.set(`clips/${open.stream}/${open.clip}.m3u8`, "#EXTM3U\n");
});
afterEach(() => p.stop());

const clipOf = (id: string, streamId: string) => ({
  id, streamId, matchTitle: "Match", label: "Trea", timestamp: "2026-12-12T12:00:10.000Z", createdAt: "2026-12-12T12:00:10.000Z", duration: 8,
  playlistUrl: `/api/clips/${id}/playlist.m3u8`, mp4Url: `/api/clips/${id}/media/${id}.mp4`, thumbnailUrl: `/api/clips/${id}/media/${id}.jpg`,
}) as never;

async function goPrivate() {
  await p.admin("PUT", "/settings", { invitationModel: "guest" });
  const res = await p.admin("PUT", `/teams/${teamId}/access`, { viewerAccess: "invitation" });
  if (res.status !== 200) throw new Error(JSON.stringify(res.body));
  live = await p.broadcast(matchId);
  await p.send(live, 10);
  await p.call("PATCH", "/api/broadcast", { status: "upcoming", message: "Hemmalaget spelar snart" });
}

const viewer = () => ({ authorization: `Bearer ${createViewerToken()}` });
const get = async (url: string, headers: Record<string, string>) => {
  const res = await p.app.inject({ url, headers });
  return { status: res.statusCode, text: res.headers["content-type"]?.toString().includes("image") ? "" : res.body, location: String(res.headers.location ?? "") };
};

const LISTS = () => ["/api/streams", "/api/vod", "/api/clips", "/api/matches", "/api/teams", "/api/broadcast", "/api/sponsors/teams"];
const BY_ID = () => [
  `/api/streams/${filmed}/clips`, `/api/vod/${filmed}`, `/api/vod/${filmed}/playlist.m3u8`, `/api/matches/${matchId}`,
  `/api/streams/${live}`, `/api/streams/${live}/dvr.m3u8`, `/api/clips/${clip}`, `/api/clips/${clip}/public`, `/api/clips/${clip}/og`, `/c/${clip}`,
  `/api/clips/${clip}/playlist.m3u8`, `/api/clips/${clip}/share.jpg`, `/api/clips/${clip}/media/${clip}.mp4`,
  `/api/media/${filmed}/segment_1_00001.ts`, `/api/media/clips/${filmed}/${clip}.jpg`, `/api/matches/${matchId}/share.png`,
  `/api/guest/clips/${guest.clip}/public`, `/api/guest/clips/${guest.clip}/media/${guest.clip}.mp4`, `/g/${guest.clip}`,
];

it("leaves the private team out of every list and answers every address as if it did not exist", async () => {
  await goPrivate();
  for (const headers of [viewer(), {}] as Record<string, string>[]) {
    for (const url of LISTS()) {
      const { text } = await get(url, headers);
      for (const secret of [filmed, live, clip, matchId, teamId, "Hemmalaget"]) expect(text, url).not.toContain(secret);
    }
    for (const url of BY_ID()) {
      const res = await get(url, headers);
      expect([401, 404].includes(res.status) || res.text === "[]", `${url} ${res.status} ${res.text} ${res.location}`).toBe(true);
      expect(res.text + res.location, url).not.toMatch(/Hemmalaget|Gästerna/);
    }
  }
  // As for one that does not exist, with the viewer code
  for (const url of BY_ID().slice(1)) expect((await get(url, viewer())).status, url).toBe(404);
});

it("still shows the other teams", async () => {
  await goPrivate();
  const v = viewer();
  const on = await p.broadcast(undefined, { team: "Andralaget", opponent: "Bortalaget" });
  expect((await get("/api/streams", v)).text).toContain(on);
  expect((await get("/api/vod", v)).text).toContain(open.stream);
  expect((await get("/api/clips", v)).text).toContain(open.clip);
  expect((await get("/api/matches", v)).text).toContain(open.match);
  expect((await get("/api/teams", v)).text).toContain("Andralaget");
  for (const url of [`/api/vod/${open.stream}`, `/api/clips/${open.clip}/public`, `/api/matches/${open.match}`, `/api/clips/${open.clip}/playlist.m3u8`]) {
    expect((await get(url, v)).status, url).toBe(200);
  }
  expect((await get(`/api/media/clips/${open.stream}/${open.clip}.jpg`, v)).status).toBe(302);
});

it("shows everything to the admin and to paired cameras", async () => {
  await goPrivate();
  const { body: paired } = await p.call("POST", "/api/devices/invites", { name: "Läktaren" });
  const token = await pair(paired);
  for (const headers of [ADMIN, { "x-admin-token": createAdminToken(), ...viewer() }, { authorization: `Bearer ${createAdminViewerToken()}` }, { "x-device-token": token }] as Record<string, string>[]) {
    expect((await get("/api/teams", headers)).text).toContain("Hemmalaget");
    expect((await get("/api/matches", headers)).text).toContain(matchId);
  }
  expect((await get("/api/streams", ADMIN)).text).toContain(live);
  expect((await get(`/api/vod/${filmed}`, ADMIN)).status).toBe(200);
});

/** A camera paired with an invitation's or a pairing code. */
async function pair(_invite: unknown): Promise<string> {
  const { body: code } = await p.call("POST", "/api/devices/pairing-code", {});
  const { body } = await p.call("POST", "/api/devices/pair", { code: code.code, name: "Läktaren" }, {});
  return body.token ?? body.deviceToken;
}

it("shares a neutral page, the same for the admin", async () => {
  await goPrivate();
  for (const headers of [{}, ADMIN] as Record<string, string>[]) {
    const page = await get(`/match/${matchId}`, headers);
    const unknown = await get("/match/00000000", headers);
    expect(page.text.replaceAll(matchId, "")).toBe(unknown.text.replaceAll("00000000", ""));
  }
});

it("lets neither the guest in nor the clips out", async () => {
  expect((await p.call("POST", "/api/guest/login", { code: guest.code }, {})).status).toBe(200);
  const { body } = await p.call("POST", "/api/guest/login", { code: guest.code }, {});
  await goPrivate();
  const as = { authorization: `Bearer ${body.token}` };
  expect((await p.call("POST", "/api/guest/login", { code: guest.code }, {})).status).toBeGreaterThanOrEqual(400);
  expect((await get("/api/guest/space", as)).status).toBe(401);
  expect((await get("/api/guest/clips.zip", as)).status).toBe(401);
});

it("gives the crest only at the address the team's own viewers get", async () => {
  await teams.setLogo(teamId, `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]).toString("base64")}`);
  const before = (await teams.get(teamId))!.logoUrl!;
  await goPrivate();
  expect((await get(before, {})).status).toBe(404);
  const now = (await teams.get(teamId))!.logoUrl!;
  expect((await get(now, {})).status).toBe(200);
});

it("counts nobody and serves no sponsor by the private match", async () => {
  await goPrivate();
  const view = await p.app.inject({ method: "POST", url: `/api/streams/${live}/view`, headers: viewer(), payload: { viewerId: "viewer-123456" } });
  expect(view.statusCode).toBe(204);
  const { body } = await p.call("GET", `/api/streams/${live}`);
  expect(body.viewers ?? 0).toBe(0);
  for (const url of [`/api/sponsors?stream=${live}`, `/api/sponsors/play?match=${matchId}`]) {
    expect((await get(url, viewer())).text, url).not.toContain("Hemmalaget");
  }
});

it.each(["https://central.example.com", ""])("hides everything when what is private cannot be read, with SPORTALONG_URL '%s'", async (url) => {
  await goPrivate();
  Object.assign(config, { SPORTALONG_URL: url });
  expect((await get("/api/vod", viewer())).text).toContain(open.stream);
  const { privateTeams } = teams;
  const { readVodIndex } = p.storage;
  const nothing = async () => {
    expect((await get("/api/teams", viewer())).text).toBe("[]");
    expect((await get("/api/streams", viewer())).text).toBe("[]");
    expect((await get(`/api/matches/${matchId}`, viewer())).status).toBe(404);
  };
  // The recordings alone: they are hidden, and so is the private team, but an open match on air goes on
  const on = await p.broadcast(undefined, { team: "Andralaget", opponent: "Bortalaget" });
  p.storage.readVodIndex = async () => { throw new Error("down"); };
  const streams = (await get("/api/streams", viewer())).text;
  expect(streams).toContain(on);
  expect(streams).not.toContain(live);
  expect((await get(`/api/streams/${on}`, viewer())).status).toBe(200);
  expect((await get(`/api/streams/${live}`, viewer())).status).toBe(404);
  expect((await get(`/api/matches/${matchId}`, viewer())).status).toBe(404);
  expect((await get("/api/teams", viewer())).text).not.toContain("Hemmalaget");
  expect((await get("/api/clips", viewer())).text).toBe("[]");
  p.storage.readVodIndex = readVodIndex;
  teams.privateTeams = async () => { throw new Error("down"); };
  await nothing();
  teams.privateTeams = privateTeams;
});

it("hides when the registry cannot be read after a restart, but only where the viewer app has been on", async () => {
  await goPrivate();
  Object.assign(config, { SPORTALONG_URL: "" });
  await p.end(live);
  streamMeta.clear();
  const { readFileIfExists } = p.storage;
  p.storage.readFileIfExists = async (key) => { if (key === "config/teams.json") throw new Error("down"); return readFileIfExists(key); };
  initServices(restreamer, p.storage as never, oscManager);
  // A new storage object, as after a restart: nothing is remembered
  const again = { ...p.storage };
  initServices(restreamer, again as never, oscManager);
  expect((await get("/api/clips", viewer())).text).toBe("[]");
  p.storage.files.delete("config/viewer-app.json");
  expect((await get("/api/clips", viewer())).text).toContain(open.clip);
});

it("does not count the private broadcasts for the open health check", async () => {
  await goPrivate();
  await p.broadcast(undefined, { team: "Andralaget", opponent: "Bortalaget" });
  expect(p.count.active).toBe(2);
  expect(healthStreamCount(p.count.active)).toBe(1);
  expect(healthStreamCount(p.count.active, "wrong")).toBe(1);
  // An update from Courtside's own site asks with the key, and waits for a private match too
  expect(healthStreamCount(p.count.active, config.API_KEY)).toBe(2);
});

it.each(["Hemmalaget vs Gästerna", "Hemmalagets match börjar 14", "Hemmalagett vs Gästerna"])("does not tell of '%s'", async (message) => {
  await goPrivate();
  await p.call("PATCH", "/api/broadcast", { status: "upcoming", message });
  expect((await get("/api/broadcast", {})).text).not.toContain("Hemmalag");
});

describe("a camera that has not said which of the club's teams it films", () => {
  const start = (body: object) => p.broadcast(undefined, { opponent: "Nykomlingarna", ...body });

  it.each([{}, { team: "Test IF" }, { team: "Hemmalagett" }, { team: "Gästerna" }])("is live only and hidden with %j", async (body) => {
    await goPrivate();
    const before = p.storage.vods.length;
    // The second time as well: a misspelt name must not become a team by being used
    for (let i = 0; i < 2; i++) {
      const id = await start(body);
      expect(streamMeta.get(id)?.liveOnly).toBe(true);
      await p.send(id, 10);
      for (const url of ["/api/streams", "/api/matches", "/api/vod", "/api/broadcast"]) {
        const { text } = await get(url, viewer());
        expect(text, url).not.toContain(id);
        expect(text, url).not.toContain("Nykomlingarna");
      }
      const { body: seen } = await p.call("GET", `/api/streams/${id}`);
      expect((await get(`/api/matches/${seen.matchId}`, viewer())).status).toBe(404);
      expect((await get("/api/streams", ADMIN)).text).toContain(id);
      await p.end(id);
      p.wait(700);
    }
    expect(p.storage.vods).toHaveLength(before);
    expect(JSON.stringify(await teams.list())).not.toContain("Hemmalagett");
  });

  it("is an open team's when the club's own name is one", async () => {
    await goPrivate();
    await p.team("Test IF");
    const id = await start({});
    expect(streamMeta.get(id)).not.toHaveProperty("liveOnly");
    expect((await get("/api/streams", viewer())).text).toContain(id);
  });

  it("changes nothing where no team is private", async () => {
    for (const body of [{}, { team: "Hemmalagett" }]) {
      const id = await start(body);
      expect(streamMeta.get(id)).not.toHaveProperty("liveOnly");
      expect((await get("/api/streams", viewer())).text).toContain(id);
    }
    expect(JSON.stringify(await teams.list())).toContain("Hemmalagett");
  });

  it("cannot be put up afterwards, but what was broadcast openly before can", async () => {
    await goPrivate();
    const { services } = recordings as unknown as { services: { isPrivate: (of: object) => Promise<boolean> } };
    expect(await services.isPrivate({ streamIds: [], team: "Hemmalagett", opponent: "X" })).toBe(true);
    expect(await services.isPrivate({ streamIds: [], team: "Andralaget", opponent: "X" })).toBe(false);
    await p.storage.addVodEntry({ ...p.storage.vod(open.stream), id: "older", matchId: undefined, homeTeam: "Test IF", awayTeam: "X" });
    expect(await services.isPrivate({ streamIds: ["older"], opponent: "X" })).toBe(false);
    expect((await p.call("PUT", "/api/broadcast/recording-only", { on: true, team: "Hemmalagett", opponent: "X" })).status).toBe(409);
  });
});

it("changes nothing for a club where no team has chosen", async () => {
  const v = viewer();
  for (const [url, expected] of [["/api/vod", filmed], ["/api/clips", clip], ["/api/matches", matchId], ["/api/teams", "Hemmalaget"]]) {
    expect((await get(url, v)).text, url).toContain(expected);
  }
  expect((await get(`/api/clips/${clip}/public`, {})).status).toBe(200);
});
