/** Who sees a match in the viewer app (kontrakt-v1 sections 3 and 4). */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import Fastify from "fastify";
import { config } from "../config.js";
import viewerRoutes from "../routes/viewer-routes.js";
import { matches, teams } from "../state.js";
import { maySee, viewerApp } from "../viewer-app/viewer-app.js";
import { CENTRAL, ViewerPlatform } from "./viewer-fakes.js";

let p: ViewerPlatform;
beforeEach(() => { p = new ViewerPlatform(); return p.start(); });
afterEach(() => p.stop());

describe("the rule", () => {
  it("shows a match in exactly the combinations of the contract", () => {
    let shown = 0;
    for (const model of ["guest", "account", "off"] as const)
      for (const access of ["invitation", "closed", undefined] as const)
        for (const opponent of ["allowed", "denied", undefined] as const)
          for (const match of ["allowed", "denied", undefined] as const) {
            const expected = model === "guest" && access === "invitation"
              && ["allowed/allowed", "allowed/undefined", "undefined/allowed"].includes(`${opponent}/${match}`);
            expect(maySee({ model, access, opponent, match }), `${model} ${access} ${opponent} ${match}`).toBe(expected);
            if (expected) shown++;
          }
    expect(shown).toBe(3);
  });

  it("holds through the API for every pair of decisions about the match and the opponent", async () => {
    const t = await p.openTeam();
    const phone = await p.phone(t);
    const id = await p.broadcast(t.matchId);
    await p.send(id, 10);
    for (const opponent of ["allowed", "denied", null])
      for (const match of ["allowed", "denied", null]) {
        await p.admin("PUT", `/opponents/${t.opponentId}/sharing`, { viewerSharing: opponent });
        await p.admin("PUT", `/matches/${t.matchId}/sharing`, { viewerSharing: match });
        const { body } = await phone("/team");
        const expected = opponent !== "denied" && match !== "denied" && (opponent === "allowed" || match === "allowed");
        expect([!!body.broadcast, body.schedule.length], `${opponent} ${match}`).toEqual([expected, expected ? 1 : 0]);
        expect(body.broadcastKnown).toBe(true);
        expect((await p.admin("GET", `/teams/${t.teamId}/matches`)).body[0]).toMatchObject({ shown: expected, live: true });
      }
  });
});

describe("a grant", () => {
  it.each([["paused"], ["pending"], ["rejected"], [401], [null]])("is unknown, not ended, while the central says %s", async (central) => {
    const t = await p.openTeam();
    const phone = await p.phone(t);
    p.central = central;
    p.wait(721);
    await viewerApp().central.register();
    expect(await phone("/team")).toMatchObject({ status: 503, body: { error: "access_unknown" } });
    p.central = "approved";
    await viewerApp().central.register();
    expect((await phone("/team")).status).toBe(200);
  });

  it("stands for twelve minutes without the central, and no longer", async () => {
    const t = await p.openTeam();
    const phone = await p.phone(t);
    p.central = null;
    p.wait(710);
    await viewerApp().central.register();
    expect((await phone("/team")).status).toBe(200);
    p.wait(20);
    expect((await phone("/team")).status).toBe(503);
  });

  it("ends when the club changes model or the team closes", async () => {
    const t = await p.openTeam();
    const phone = await p.phone(t);
    for (const invitationModel of ["account", "off"]) {
      await p.admin("PUT", "/settings", { invitationModel });
      expect(await phone("/team")).toMatchObject({ status: 401, body: { error: "access_ended" } });
    }
    await p.admin("PUT", "/settings", { invitationModel: "guest" });
    expect((await phone("/team")).status).toBe(200);
    await p.admin("PUT", `/teams/${t.teamId}/access`, { viewerAccess: "closed" });
    expect((await phone("/team")).status).toBe(401);
  });

  it("is unknown when storage cannot be read", async () => {
    const t = await p.openTeam();
    const phone = await p.phone(t);
    const { invitations } = viewerApp().store;
    const read = invitations.read;
    invitations.read = async () => { throw new Error("down"); };
    expect((await phone("/team")).status).toBe(503);
    invitations.read = read;
  });

  it("cannot be made up or changed", async () => {
    const t = await p.openTeam();
    const other = await p.invite(t.teamId);
    const { body } = await p.join(t);
    const as = (authorization: string) => p.call("GET", "/api/viewer/v1/team", undefined, { authorization });
    for (const bad of ["", "Bearer ", `Bearer ${body.grant}x`, `Bearer ${body.grant.replace(t.invitationId, other.invitationId)}`,
      `Bearer ${body.grant.replace(".guest.", ".account.")}`, `Bearer ${config.API_KEY}`]) {
      expect((await as(bad)).status, bad).toBe(401);
    }
  });

  it("is the same for everyone who joins, and nothing is stored about them", async () => {
    const t = await p.openTeam();
    const before = JSON.stringify([...p.storage.files]);
    const [a, b] = [await p.join(t), await p.join(t)];
    expect(a.body.grant).toBe(b.body.grant);
    expect(JSON.stringify([...p.storage.files])).toBe(before);
  });
});

describe("an invitation", () => {
  it("stops the playlist and the segments the moment it is revoked, and only its own", async () => {
    const t = await p.openTeam();
    const second = await p.invite(t.teamId);
    const [one, two] = [await p.phone(t), await p.phone(second)];
    const id = await p.broadcast(t.matchId);
    await p.send(id, 12);
    const { broadcast } = (await one("/team")).body;
    const live = `/broadcasts/${broadcast.id}/live/${broadcast.revision}`;
    expect((await one(`${live}/index.m3u8`)).status).toBe(200);
    expect((await one(`${live}/3.ts`)).status).toBe(200);

    await p.admin("DELETE", `/teams/${t.teamId}/invitations/${t.invitationId}`);
    for (const path of ["/index.m3u8", "/3.ts"]) {
      expect((await one(live + path)).status).toBe(401);
      expect((await two(live + path)).status).toBe(200);
    }
    expect(await p.join(t)).toMatchObject({ status: 403, body: { error: "invitation_ended" } });
  });

  it("stops them when its time is up", async () => {
    const t = await p.openTeam();
    const phone = await p.phone(await p.invite(t.teamId, 60 * 60 * 1000));
    p.wait(3580);
    const id = await p.broadcast(t.matchId);
    await p.send(id, 12);
    const { broadcast } = (await phone("/team")).body;
    const segment = `/broadcasts/${broadcast.id}/live/${broadcast.revision}/3.ts`;
    expect((await phone(segment)).status).toBe(200);
    p.wait(10);
    expect((await phone(segment)).status).toBe(401);
  });

  it("says only to the one with the right secret that it has ended", async () => {
    const t = await p.openTeam();
    await p.admin("DELETE", `/teams/${t.teamId}/invitations/${t.invitationId}`);
    expect((await p.join({ ...t, secret: "wrong" })).body).toEqual({ error: "not_available" });
    expect((await p.join({ invitationId: "unknown", secret: t.secret })).body).toEqual({ error: "not_available" });
  });

  it("is never stored with its secret", async () => {
    const t = await p.openTeam();
    expect([...p.storage.files.values()].join()).not.toContain(t.secret);
  });

  it("can be tried again when the central has not been heard", async () => {
    const t = await p.openTeam();
    p.wait(721);
    expect(await p.join(t)).toMatchObject({ status: 503, body: { error: "access_unknown" } });
    expect((await p.join({ ...t, secret: "wrong" })).status).toBe(403);
    p.central = "paused";
    await viewerApp().central.register();
    expect((await p.join(t)).body).toEqual({ error: "not_available" });
  });
});

describe("the team", () => {
  it("never shows another team's match", async () => {
    const t = await p.openTeam();
    const other = await p.openTeam({ team: "Andralaget", opponent: "Bortalaget" });
    const phone = await p.phone(t);
    const id = await p.broadcast(other.matchId);
    await p.send(id, 10);
    const { body } = await phone("/team");
    expect(body.broadcast).toBeNull();
    expect(JSON.stringify(body)).not.toContain("Bortalaget");
    const theirs = (await (await p.phone(other))("/team")).body.broadcast;
    expect(theirs.state).toBe("live");
    expect((await phone(`/broadcasts/${theirs.id}`)).status).toBe(404);
    expect((await phone(`/broadcasts/${theirs.id}/live/${theirs.revision}/index.m3u8`)).status).toBe(404);
  });

  it("does not say who another own team is when that team is closed", async () => {
    const t = await p.openTeam({ opponent: "Gästerna" });
    const closed = await p.team("Stängda laget");
    await p.admin("PUT", `/teams/${closed}/access`, { viewerAccess: "closed" });
    const m = await matches.create({ date: "2026-12-13", ownTeamName: "Hemmalaget", opponentId: closed });
    await matches.setSharing(m.id, () => ({ viewerSharing: "allowed" }));
    const { body } = await (await p.phone(t))("/team");
    expect(body.schedule).toHaveLength(1);
    expect(JSON.stringify(body)).not.toContain("Stängda laget");
  });

  it("tells of matches from today on, and which a camera has announced", async () => {
    const t = await p.openTeam();
    await p.admin("PUT", `/opponents/${t.opponentId}/sharing`, { viewerSharing: "allowed" });
    await matches.create({ date: "2026-12-11", ownTeamName: "Hemmalaget", opponentName: "Gästerna" });
    const soon = await matches.create({ date: "2026-12-14", ownTeamName: "Hemmalaget", opponentName: "Gästerna" });
    await p.call("PATCH", "/api/broadcast", { status: "upcoming", matchId: soon.id });
    const { schedule } = (await (await p.phone(t))("/team")).body;
    expect(schedule.map((m: { date: string; coverage: string }) => [m.date, m.coverage]))
      .toEqual([["2026-12-12", "unconfirmed"], ["2026-12-14", "planned"]]);
    expect(JSON.stringify(schedule)).not.toContain(soon.id);
  });
});

describe("the central", () => {
  it("is told who we are with one id and one secret, stored before they are used", async () => {
    const saved = JSON.parse(p.storage.files.get("config/viewer-app.json")!);
    p.central = null;
    await viewerApp().central.register();
    p.central = "approved";
    await viewerApp().central.register();
    expect(p.asked).toHaveLength(3);
    for (const a of p.asked) {
      expect(a).toMatchObject({ method: "PUT", url: `${CENTRAL}/v1/installations/${saved.id}`, auth: `Bearer ${saved.secret}` });
      expect(Object.keys(a.body!).sort()).toEqual(["address", "contact", "contract", "features", "name", "version"]);
      expect(a.body).toMatchObject({ address: "https://live.example.com", contract: 1 });
    }
    expect(saved.id).toMatch(/^[A-Za-z0-9_-]{8,100}$/);
    expect(saved.secret).toMatch(/^.{32,256}$/);
  });

  it.each(["http://localhost:18000", "http://namn.local:18000"])("is given %s as it is", async (url) => {
    const before = config.PUBLIC_SITE_URL;
    Object.assign(config, { PUBLIC_SITE_URL: url });
    await viewerApp().central.register();
    Object.assign(config, { PUBLIC_SITE_URL: before });
    expect(p.asked.at(-1)!.body!.address).toBe(url);
  });

  it("is not asked without an address, and the club is told why", async () => {
    const before = config.PUBLIC_SITE_URL;
    Object.assign(config, { PUBLIC_SITE_URL: "" });
    p.wait(721);
    await viewerApp().central.register();
    Object.assign(config, { PUBLIC_SITE_URL: before });
    expect(p.asked).toHaveLength(1);
    expect((await p.admin("GET", "/status")).body.central).toMatchObject({ status: null, message: expect.stringContaining("PUBLIC_SITE_URL") });
  });

  it("is told the address the installer gave, when the club has set none", async () => {
    const before = config.PUBLIC_SITE_URL;
    Object.assign(config, { PUBLIC_SITE_URL: "", SITE_ADDRESS: "https://klubben.apps.osaas.io" });
    await viewerApp().central.register();
    Object.assign(config, { PUBLIC_SITE_URL: before, SITE_ADDRESS: "" });
    expect(p.asked.at(-1)!.body).toMatchObject({ address: "https://klubben.apps.osaas.io" });
  });

  it("closes for good on 410, and hears of a removal", async () => {
    p.central = 410;
    await viewerApp().central.register();
    expect(viewerApp().central.view().status).toBe("closed");
    await viewerApp().central.withdraw();
    expect(p.asked.at(-1)!.method).toBe("DELETE");
  });
});

it("is not there at all without SPORTALONG_URL", async () => {
  const t = await p.openTeam();
  const { body } = await p.join(t);
  Object.assign(config, { SPORTALONG_URL: "" });
  expect((await p.join(t)).status).toBe(404);
  expect((await p.call("GET", "/api/viewer/v1/capabilities", undefined, {})).status).toBe(404);
  expect((await p.call("GET", "/api/viewer/v1/team", undefined, { authorization: `Bearer ${body.grant}` })).status).toBe(404);
  expect((await p.admin("GET", "/status")).status).toBe(404);
  // The choice still stands: what was private does not become public
  expect((await teams.viewerSettings(t.teamId))?.viewerAccess).toBe("invitation");
});

it("says nothing of the club to a stranger", async () => {
  const { body } = await p.call("GET", "/api/viewer/v1/capabilities", undefined, {});
  expect(body).toEqual({ contract: 1, installationId: expect.any(String), features: ["guest-invitations", "live-only", "covers"] });
});

describe("a no", () => {
  it.each(["an opponent's", "a closed own team's"])("outlives %s place in the registry", async (whose) => {
    const own = whose.startsWith("a closed");
    const other = await p.team("Lag B", own);
    const t = await p.openTeam({ opponent: "Lag B" });
    const phone = await p.phone(t);
    const shown = async () => (await phone("/team")).body.schedule.length;
    expect(await shown()).toBe(1);
    if (own) await p.admin("PUT", `/teams/${other}/access`, { viewerAccess: "closed" });
    else await p.admin("PUT", `/opponents/${other}/sharing`, { viewerSharing: "denied" });
    expect(await shown()).toBe(0);
    await p.call("DELETE", `/api/admin/teams/${other}`);
    expect(await shown()).toBe(0);
    // It is kept in storage, and comes back with the name
    expect(p.storage.files.get("config/teams.json")).toContain("removedDenied");
    const back = await p.team("lag b", own);
    expect(back).not.toBe(other);
    expect(await teams.viewerSettings(back)).toMatchObject(own ? { viewerAccess: "closed" } : { viewerSharing: "denied" });
    expect(await shown()).toBe(0);
    if (own) return;
    // Now there is somewhere to take it back, and an edit does not bring it back
    await p.admin("PUT", `/opponents/${back}/sharing`, { viewerSharing: "allowed" });
    await p.call("PUT", `/api/admin/teams/${back}`, { color: "#112233" });
    expect(await shown()).toBe(1);
    await p.call("DELETE", `/api/admin/teams/${back}`);
    expect(await shown()).toBe(1);
  });

  it("is the stricter of two merged teams'", async () => {
    for (const [keep, drop, access] of [["invitation", "closed", "closed"], ["closed", "invitation", "closed"], ["invitation", null, "invitation"], [null, "closed", "closed"]] as const) {
      const [a, b] = [await p.team(`Kvar ${keep} ${drop}`), await p.team(`Bort ${keep} ${drop}`)];
      if (keep) await teams.setViewerAccess(a, keep);
      if (drop) await teams.setViewerAccess(b, drop);
      await teams.merge(a, b);
      expect((await teams.viewerSettings(a))?.viewerAccess).toBe(access);
    }
  });

  it("from either of two own teams stands, and only the team itself or the admin takes it back", async () => {
    const b = await p.team("Lag B");
    const t = await p.openTeam({ opponent: "Lag B" });
    await p.admin("PUT", `/teams/${b}/access`, { viewerAccess: "invitation" });
    const phones = [await p.phone(t), await p.phone(await p.invite(b))];
    const shown = async () => Promise.all(phones.map(async (get) => (await get("/team")).body.schedule.length));
    const leader = async (id: string) => {
      const { code } = (await p.admin("POST", "/leaders", { name: "L", teamIds: [id] })).body;
      return { "x-leader-token": String((await p.admin("POST", "/login", { code }, {})).body.token) };
    };
    const [la, lb] = [await leader(t.teamId), await leader(b)];
    const say = (viewerSharing: string | null, headers?: Record<string, string>, teamId?: string) =>
      p.admin("PUT", `/matches/${t.matchId}/sharing`, { viewerSharing, ...(teamId && { teamId }) }, headers);
    expect(await shown()).toEqual([1, 1]);
    await say("denied", lb);
    expect(await shown()).toEqual([0, 0]);
    for (const value of ["allowed", null, "allowed"]) {
      expect((await say(value, la)).status).toBe(200);
      expect(await shown()).toEqual([0, 0]);
    }
    expect((await say("allowed", la, b)).status).toBe(404);
    expect((await p.admin("GET", `/teams/${t.teamId}/matches`, undefined, la)).body[0])
      .toMatchObject({ viewerSharing: "allowed", otherTeamSharing: "denied", shown: false });
    await say("allowed", undefined, b);
    expect(await shown()).toEqual([1, 1]);
    await say("denied");
    expect((await p.admin("GET", `/teams/${b}/matches`)).body[0]).toMatchObject({ viewerSharing: "denied", otherTeamSharing: "denied" });
  });

  it("stored before the teams had one each is both's", async () => {
    const b = await p.team("Lag B");
    const t = await p.openTeam({ opponent: "Lag B" });
    const phone = await p.phone(t);
    await matches.setSharing(t.matchId, () => ({ viewerSharing: "denied" }));
    expect((await phone("/team")).body.schedule).toEqual([]);
    await p.admin("PUT", `/matches/${t.matchId}/sharing`, { viewerSharing: "allowed", teamId: t.teamId });
    expect((await phone("/team")).body.schedule).toEqual([]);
    await p.admin("PUT", `/matches/${t.matchId}/sharing`, { viewerSharing: null, teamId: b });
    expect((await phone("/team")).body.schedule).toHaveLength(1);
  });
});

it("writes nobody's address in the log, not for a wrong path either", async () => {
  const lines: string[] = [];
  const app = Fastify({ logger: { stream: { write: (line: string) => { lines.push(line); } } } });
  await app.register(viewerRoutes, { prefix: "/api/viewer/v1", logLevel: "warn" });
  app.get("/other", async () => "ok");
  for (const url of ["/api/viewer/v1/team", "/api/viewer/v1/capabilities", "/api/viewer/v1/nowhere"]) await app.inject({ url, remoteAddress: "192.0.2.7" });
  expect(lines).toEqual([]);
  await app.inject({ url: "/other", remoteAddress: "192.0.2.7" });
  expect(lines.join()).toContain("192.0.2.7");
  await app.close();
  // index.ts is what registers it
  expect(readFileSync(new URL("../index.ts", import.meta.url), "utf8")).toMatch(/viewerRoutes, \{[^}]*logLevel: "warn"/);
});

it("lets a stranger behind the same proxy shut nobody out", async () => {
  const t = await p.openTeam();
  let last = 0;
  for (let i = 0; i < 301; i++) last = (await p.join({ invitationId: "guess", secret: "x" })).status;
  expect(last).toBe(429);
  expect((await p.join(t)).status).toBe(200);
});
