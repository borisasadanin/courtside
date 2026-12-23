/** The club's own side of the viewer app (kontrakt-v1 section 5). */
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { teams } from "../state.js";
import { viewerApp } from "../viewer-app/viewer-app.js";
import { ViewerPlatform } from "./viewer-fakes.js";

const ffmpeg: string = createRequire(import.meta.url)("ffmpeg-static");
/** A picture with a place written into it. */
function picture(size = "2000x1000"): Buffer {
  const jpeg = spawnSync(ffmpeg, ["-loglevel", "error", "-f", "lavfi", "-i", `color=red:s=${size}`, "-frames:v", "1", "-c:v", "mjpeg", "-f", "image2pipe", "-"]).stdout;
  return Buffer.concat([jpeg.subarray(0, 2), Buffer.from([0xff, 0xfe, 0, 9]), Buffer.from("GPS59.3"), jpeg.subarray(2)]);
}
const dataUrl = (bytes: Buffer, type = "jpeg") => `data:image/${type};base64,${bytes.toString("base64")}`;

let p: ViewerPlatform;
let t: Awaited<ReturnType<ViewerPlatform["openTeam"]>>;
beforeEach(async () => { p = new ViewerPlatform(); await p.start(); t = await p.openTeam(); });
afterEach(() => p.stop());

async function leader(teamIds: string[], name = "Kim") {
  const { body } = await p.admin("POST", "/leaders", { name, teamIds });
  const login = await p.admin("POST", "/login", { code: body.code }, {});
  return { id: body.leader.id as string, code: body.code as string, headers: { "x-leader-token": String(login.body.token) } };
}
const upload = (more: object = {}, headers?: Record<string, string>) =>
  p.admin("POST", `/teams/${t.teamId}/covers`, { dataUrl: dataUrl(picture()), rightsConfirmed: true, focusX: 0.2, focusY: 0.4, ...more }, headers);

describe("a leader", () => {
  it("reaches their own team and nothing of another", async () => {
    const other = await p.openTeam({ team: "Andralaget", opponent: "Bortalaget" });
    const cover = (await p.admin("POST", `/teams/${other.teamId}/covers`, { dataUrl: dataUrl(picture("64x64")), rightsConfirmed: true })).body.id;
    const kim = await leader([t.teamId]);
    const as = (method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", path: string, body?: object) => p.admin(method, path, body, kim.headers);

    const status = (await as("GET", "/status")).body;
    expect(status).toMatchObject({ role: "leader", teams: [{ id: t.teamId, activeInvitations: 1, viewerAccess: "invitation", onAir: false, cover: null, about: null }] });
    expect(status.teams).toHaveLength(1);
    expect((await as("PUT", `/teams/${t.teamId}/about`, { detail: "P12" })).status).toBe(200);

    const o = `/teams/${other.teamId}`;
    for (const [method, path, body] of [
      ["PUT", `${o}/access`, { viewerAccess: "closed" }], ["PUT", `${o}/about`, {}], ["GET", `${o}/invitations`],
      ["POST", `${o}/invitations`, { expiresAt: p.iso(1e8) }], ["DELETE", `${o}/invitations/${other.invitationId}`],
      ["DELETE", `/teams/${t.teamId}/invitations/${other.invitationId}`],
      ["GET", `${o}/matches`], ["PUT", `/matches/${other.matchId}/sharing`, { viewerSharing: "denied" }], ["GET", `${o}/covers`],
      ["POST", `${o}/covers`, { rightsConfirmed: true }], ["PATCH", `${o}/covers/${cover}`, { published: true }], ["DELETE", `${o}/covers/${cover}`],
      ["GET", `${o}/covers/${cover}/image`], ["GET", `/teams/${t.teamId}/covers/${cover}/image`], ["PUT", `${o}/cover`, { choice: null }],
    ] as const) expect((await as(method, path, body)).status, `${method} ${path}`).toBe(404);
    for (const [method, path, body] of [
      ["PUT", "/settings", { invitationModel: "off" }], ["GET", "/leaders"], ["POST", "/leaders", { name: "x", teamIds: [t.teamId] }],
      ["DELETE", `/leaders/${kim.id}`], ["PUT", `/opponents/${t.opponentId}/sharing`, { viewerSharing: "allowed" }],
    ] as const) expect((await as(method, path, body)).status, `${method} ${path}`).toBe(403);
    expect(JSON.stringify((await as("GET", "/log")).body)).not.toContain(other.teamId);
  });

  it("is out the moment they are removed, and their code is not stored", async () => {
    const kim = await leader([t.teamId]);
    expect(kim.code).toMatch(/^[A-Z2-9]{10}$/);
    expect([...p.storage.files.values()].join()).not.toContain(kim.code);
    await p.admin("DELETE", `/leaders/${kim.id}`);
    expect((await p.admin("GET", "/status", undefined, kim.headers)).status).toBe(401);
    expect((await p.admin("POST", "/login", { code: kim.code }, {})).status).toBe(401);
  });

  it("cannot try codes without end", async () => {
    let last = 0;
    for (let i = 0; i < 21; i++) last = (await p.admin("POST", "/login", { code: "AAAAAAAAAA" }, {})).status;
    expect(last).toBe(429);
    // A stranger's guesses, from what may be everyone's address, shut nobody out
    expect((await leader([t.teamId])).headers["x-leader-token"]).toMatch(/^leader\./);
  });
});

it("lets nobody in without a token", async () => {
  for (const headers of [{}, { "x-leader-token": "leader.x.9999999999999.a.b" }, { "x-admin-token": "x" }] as Record<string, string>[]) {
    expect((await p.admin("GET", "/status", undefined, headers)).status).toBe(401);
  }
});

describe("invitations", () => {
  it("last between an hour and a year, and need a team that may be seen", async () => {
    const make = (ms: number) => p.admin("POST", `/teams/${t.teamId}/invitations`, { expiresAt: p.iso(ms) });
    expect((await make(30 * 60e3)).status).toBe(400);
    expect((await make(367 * 864e5)).status).toBe(400);
    expect((await make(366 * 864e5)).status).toBe(201);
    await p.admin("PUT", `/teams/${t.teamId}/access`, { viewerAccess: "closed" });
    expect((await make(864e5)).status).toBe(409);
  });

  it("have a link only while they are active", async () => {
    const { body } = await p.admin("GET", `/teams/${t.teamId}/invitations`);
    expect(body[0]).toMatchObject({ id: t.invitationId, status: "active", createdBy: "admin" });
    expect(body[0].link).toMatch(/^https:\/\/central\.example\.com\/i#v1\.[\w-]+\.[\w-]+\.[\w-]+$/);
    await p.admin("DELETE", `/teams/${t.teamId}/invitations/${t.invitationId}`);
    const [revoked] = (await p.admin("GET", `/teams/${t.teamId}/invitations`)).body;
    expect(revoked).toMatchObject({ status: "revoked", revokedAt: expect.any(String) });
    expect(revoked).not.toHaveProperty("link");
  });
});

describe("covers", () => {
  it("are chosen in the contract's order: badge, match, team, library", async () => {
    const phone = await p.phone(t);
    const seen = async () => {
      const { cover, broadcast } = (await phone("/team")).body;
      return [cover.id ?? cover.kind, broadcast.cover.id ?? broadcast.cover.kind];
    };
    await p.broadcast(t.matchId);
    expect(await seen()).toEqual(["basket-1", "basket-1"]);
    expect((await phone("/team")).body.cover.label).toBe("ai");

    const team = (await upload()).body.id;
    const match = (await upload({ matchId: t.matchId, expiresAt: p.iso(3600e3) })).body.id;
    const path = (id: string) => `/teams/${t.teamId}/covers/${id}`;
    const choose = (choice: object | null) => p.admin("PUT", `/teams/${t.teamId}/cover`, { choice });
    expect((await choose({ kind: "image", coverId: team })).status).toBe(409);
    expect(await seen()).toEqual(["basket-1", "basket-1"]);
    expect((await phone(`/covers/${team}`)).status).toBe(404);

    await p.admin("PATCH", path(team), { published: true });
    await choose({ kind: "image", coverId: team });
    expect(await seen()).toEqual([team, team]);
    await p.admin("PATCH", path(match), { published: true });
    expect(await seen()).toEqual([team, match]);
    expect((await phone("/team")).body.cover).toEqual({ kind: "image", id: team, focusX: 0.2, focusY: 0.4, label: null });
    for (const id of [team, match, "basket-1"]) expect((await phone(`/covers/${id}`)).status).toBe(200);

    await choose({ kind: "badge" });
    expect(await seen()).toEqual(["badge", "badge"]);
    await choose({ kind: "image", coverId: team });
    p.wait(3601);
    await viewerApp().central.register();
    expect(await seen()).toEqual([team, team]);
    await p.admin("PATCH", path(match), { expiresAt: null });
    expect(await seen()).toEqual([team, match]);
    await p.admin("DELETE", path(team));
    expect(await seen()).toEqual(["basket-1", match]);
    expect((await p.admin("GET", "/status")).body.teams.find((x: { id: string }) => x.id === t.teamId).cover).toBeNull();
  });

  it("are written anew: no larger than 1 600 across, and without what was hidden in them", async () => {
    const { body } = await upload();
    const stored = await p.storage.downloadBuffer(`config/viewer-covers/${t.teamId}/${body.id}.jpg`);
    expect(picture().includes("GPS59.3")).toBe(true);
    expect(stored.includes("GPS59.3")).toBe(false);
    const probe = spawnSync(ffmpeg, ["-i", "-"], { input: stored }).stderr.toString();
    expect(probe).toContain("1600x800");
    expect(body).toMatchObject({ published: false, focusX: 0.2, focusY: 0.4 });
    expect((await p.call("GET", `/api/media/config/viewer-covers/${t.teamId}/${body.id}.jpg`, undefined, {})).status).not.toBe(302);
  });

  it("leave what there was when the upload is wrong", async () => {
    const { body } = await upload();
    const before = JSON.stringify([...p.storage.files.keys()]);
    const good = picture("64x64");
    for (const wrong of [
      { dataUrl: "data:image/svg+xml;base64,PHN2Zz4=" }, { dataUrl: dataUrl(good.subarray(0, 40)) }, { dataUrl: dataUrl(Buffer.from("#EXTM3U\n")) },
      { dataUrl: undefined }, { rightsConfirmed: false }, { matchId: "other" }, { focusX: 2 }, { expiresAt: "igår" },
    ]) expect((await upload(wrong)).status, JSON.stringify(wrong).slice(0, 60)).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify([...p.storage.files.keys()])).toBe(before);
    expect((await p.admin("GET", `/teams/${t.teamId}/covers`)).body.map((c: { id: string }) => c.id)).toEqual([body.id]);
  });

  it("take a picture of several megabytes, and refuse one over eight", async () => {
    const pad = (mb: number) => dataUrl(Buffer.concat([picture("64x64"), Buffer.alloc(mb * 1024 * 1024)]));
    expect((await upload({ dataUrl: pad(5) })).status).toBe(201);
    expect((await upload({ dataUrl: pad(8.5) })).status).toBe(413);
  });
});

describe("a match's own picture", () => {
  const list = async () => (await p.admin("GET", `/teams/${t.teamId}/covers`)).body;
  const files = () => [...p.storage.files.keys()].filter((k) => k.includes("viewer-covers"));
  const DAY = 86400;
  const log = { warn: () => {} };
  async function published() {
    const { id } = (await upload({ matchId: t.matchId })).body;
    await p.admin("PATCH", `/teams/${t.teamId}/covers/${id}`, { published: true });
    return id as string;
  }

  it("is given out until the match day is over in the club's time, and deleted within a week", async () => {
    const phone = await p.phone(t);
    const id = await published();
    const status = async () => { await viewerApp().central.register(); return (await phone(`/covers/${id}`)).status; };
    // 23:30 in Sweden, then half past midnight
    p.wait(10.5 * 3600);
    expect(await status()).toBe(200);
    p.wait(3600);
    expect(await status()).toBe(404);
    // Still there for the club to see and remove
    expect((await list())[0]).toMatchObject({ id, matchOver: true, removeOn: "2026-12-19", match: { date: "2026-12-12", opponent: "Gästerna" } });
    p.wait(5 * DAY);
    await viewerApp().tidy(log);
    expect(files()).toHaveLength(1);
    p.wait(DAY);
    await viewerApp().tidy(log);
    expect(files()).toEqual([]);
    expect(await list()).toEqual([]);
  });

  it("goes thirty days after it was published when the match is gone, and a team's own stays", async () => {
    await published();
    await upload();
    await p.call("DELETE", `/api/admin/matches/${t.matchId}`);
    p.wait(29 * DAY);
    await viewerApp().tidy(log);
    expect(files()).toHaveLength(2);
    p.wait(DAY + 60);
    await viewerApp().tidy(log);
    expect(files()).toHaveLength(1);
    expect((await list())[0]).not.toHaveProperty("matchId");
  });
});

describe("a picture that could not be deleted", () => {
  it("can be deleted again", async () => {
    const { id } = (await upload()).body;
    const { deleteObject } = p.storage;
    p.storage.deleteObject = async () => { throw new Error("down"); };
    const path = `/teams/${t.teamId}/covers/${id}`;
    expect((await p.admin("DELETE", path)).status).toBe(500);
    p.storage.deleteObject = deleteObject;
    expect((await p.admin("DELETE", path)).status).toBe(204);
    expect([...p.storage.files.keys()].filter((k) => k.includes("viewer-covers"))).toEqual([]);
  });

  it("goes by itself when its team was removed", async () => {
    await upload();
    const { deletePrefix } = p.storage;
    p.storage.deletePrefix = async () => { throw new Error("down"); };
    expect((await p.call("DELETE", `/api/admin/teams/${t.teamId}`)).status).toBe(204);
    const left = () => [...p.storage.files.keys()].filter((k) => k.includes("viewer-covers"));
    expect(left()).toHaveLength(1);
    p.storage.deletePrefix = deletePrefix;
    await viewerApp().tidy({ warn: () => {} });
    expect(left()).toEqual([]);
  });

  it("is not left behind by an upload that failed", async () => {
    const { uploadBuffer } = p.storage;
    p.storage.uploadBuffer = async (key, body) => { if (key.endsWith("viewer-teams.json")) throw new Error("down"); return uploadBuffer(key, body); };
    expect((await upload()).status).toBe(500);
    p.storage.uploadBuffer = uploadBuffer;
    expect([...p.storage.files.keys()].filter((k) => k.includes("viewer-covers"))).toEqual([]);
  });
});

describe("what is said of a team", () => {
  it("reaches the viewer, field by field", async () => {
    const about = { description: { sv: "Hej", en: "" }, contact: "", venue: " Hallen ", website: "https://example.com", detail: "P12" };
    await p.admin("PUT", `/teams/${t.teamId}/about`, about);
    const { body } = await (await p.phone(t))("/team");
    expect(body.about).toEqual({ description: { sv: "Hej" }, venue: "Hallen", website: "https://example.com" });
    expect(body.team).toMatchObject({ detail: "P12", sport: "basketball" });
    expect((await p.admin("PUT", `/teams/${t.teamId}/about`, { website: "javascript:alert(1)" })).status).toBe(400);
    await p.admin("PUT", `/teams/${t.teamId}/about`, {});
    expect((await (await p.phone(t))("/team")).body.about).toBeNull();
  });
});

it("keeps reports for thirty days, and only what was said", async () => {
  const { body } = await p.join(t);
  const report = (b: object) => p.call("POST", "/api/viewer/v1/report", b, { authorization: `Bearer ${body.grant}` });
  expect((await report({ kind: "privacy", message: "Hej" })).status).toBe(204);
  expect((await report({ kind: "other", message: "x".repeat(501) })).status).toBe(400);
  expect((await report({ kind: "spam" })).status).toBe(400);
  const [r] = (await p.admin("GET", "/reports")).body;
  expect(r).toEqual({ id: expect.any(String), at: expect.any(String), teamId: t.teamId, kind: "privacy", message: "Hej" });
  p.wait(31 * 86400);
  expect((await p.admin("GET", "/reports")).body).toEqual([]);
});

it("logs decisions without a secret in them", async () => {
  const kim = await leader([t.teamId]);
  await p.admin("PUT", `/matches/${t.matchId}/sharing`, { viewerSharing: null }, kim.headers);
  const { body } = await p.admin("GET", "/log");
  expect(body[0]).toMatchObject({ by: "Kim", action: "match_sharing", from: "allowed", to: null, matchId: t.matchId });
  expect(body.map((e: { action: string }) => e.action)).toEqual(expect.arrayContaining(["settings", "access", "invitation_created", "leader_created"]));
  const said = JSON.stringify(body);
  for (const secret of [t.secret, kim.code, kim.headers["x-leader-token"]]) expect(said).not.toContain(secret);
});

it("forgets a team that is removed", async () => {
  await upload();
  await p.call("DELETE", `/api/admin/teams/${t.teamId}`);
  expect(await teams.get(t.teamId)).toBeNull();
  expect([...p.storage.files.keys()].filter((k) => k.includes("viewer-covers"))).toEqual([]);
  expect((await p.join(t)).status).toBe(403);
});
