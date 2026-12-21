import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAdminToken, createViewerToken } from "../auth.js";
import { mutableConfig } from "../config.js";
import {
  GRAPHICS_KEY, GRAPHIC_VERSION, GraphicsSettingsStore, resolveGraphics, type GraphicSettings,
} from "../graphics.js";
import { matches, minio, streamMeta, teams } from "../state.js";
import { restoreStreamMeta, saveStreamMeta } from "../stream-meta-store.js";
import graphicsRoutes from "../routes/graphics-routes.js";
import scoreboardRoutes from "../routes/scoreboard-routes.js";
import teamRoutes from "../routes/team-routes.js";
import { ADMIN, memoryStorage, Platform } from "./film-fakes.js";

const DECEMBER = "2026-12-12";
const AT = new Date(`${DECEMBER}T12:00:00Z`);
const ROOT = "/api/admin/graphics";

describe("graphics precedence and calendar", () => {
  const settings: GraphicSettings = {
    club: { theme: "christmas", intervals: [{ id: "club", theme: "standard", from: DECEMBER, to: DECEMBER }] },
    teams: {
      first: { theme: "standard", intervals: [{ id: "team", theme: "easter", from: DECEMBER, to: DECEMBER }] },
      second: { theme: "christmas", intervals: [] },
    },
    matches: { own: "standard" },
  };

  it.each([
    ["own", DECEMBER, "first", "standard", "match"],
    ["other", DECEMBER, "first", "easter", "team-interval"],
    ["other", "2026-12-13", "first", "standard", "team-default"],
    ["other", DECEMBER, "second", "christmas", "team-default"],
    ["other", DECEMBER, "missing", "standard", "club-interval"],
    ["other", "2026-12-13", null, "christmas", "club-default"],
  ])("resolves %s on %s for %s", (id, date, teamId, theme, source) => {
    expect(resolveGraphics(settings, { match: { id, date }, teamId, at: AT }))
      .toMatchObject({ theme, source, version: GRAPHIC_VERSION, date });
  });

  it("inherits when an explicit match choice is cleared", () => {
    const match = { id: "own", date: DECEMBER };
    expect(resolveGraphics(settings, { match, matchTheme: null, teamId: "first", at: AT }))
      .toMatchObject({ source: "team-interval", theme: "easter", ruleId: "team" });
  });

  it("uses the club's calendar at midnight and respects Easter's exact dates", async () => {
    const store = new GraphicsSettingsStore(memoryStorage());
    for (const [theme, from, to] of [
      ["christmas", "2026-12-31", "2027-01-02"],
      ["easter", "2027-03-27", "2027-03-28"],
      ["easter", "2028-04-16", "2028-04-17"],
    ]) {
      await store.setInterval(null, { theme, from, to }, async () => {});
    }
    const choices = await store.read();
    const at = (iso: string) => resolveGraphics(choices, { at: new Date(iso) });
    expect(at("2026-12-30T22:59:59Z")).toMatchObject({ date: "2026-12-30", source: "standard" });
    expect(at("2026-12-30T23:00:00Z")).toMatchObject({ date: "2026-12-31", theme: "christmas" });
    expect(at("2027-01-02T22:59:59Z")).toMatchObject({ date: "2027-01-02", theme: "christmas" });
    expect(at("2027-01-02T23:00:00Z")).toMatchObject({ date: "2027-01-03", source: "standard" });
    expect(at("2027-03-28T12:00:00Z").theme).toBe("easter");
    expect(at("2028-03-28T12:00:00Z").theme).toBe("standard");
    expect(at("2028-04-16T12:00:00Z").theme).toBe("easter");
  });

  it("serializes independent edits and isolates installations with the same team id", async () => {
    const disk = memoryStorage();
    const a = new GraphicsSettingsStore(disk);
    const b = new GraphicsSettingsStore(memoryStorage());
    const check = async () => {};
    expect(await a.read()).toEqual({ club: { theme: null, intervals: [] }, teams: {}, matches: {} });
    await Promise.all([
      a.setDefault(null, "christmas", check),
      a.setDefault("same", "easter", check),
      a.setMatchTheme("match", "standard", check),
      b.setDefault("same", "christmas", check),
    ]);
    const reread = new GraphicsSettingsStore(disk);
    expect(await reread.read()).toMatchObject({
      club: { theme: "christmas" }, teams: { same: { theme: "easter" } }, matches: { match: "standard" },
    });
    expect((await b.read()).teams.same.theme).toBe("christmas");
    const failedWrite = vi.spyOn(disk, "uploadBuffer").mockRejectedValueOnce(new Error("offline"));
    await expect(reread.setDefault("same", null, check)).rejects.toThrow("offline");
    expect((await reread.read()).teams.same.theme).toBe("easter");
    expect((await new GraphicsSettingsStore(disk).read()).teams.same.theme).toBe("easter");
    failedWrite.mockRestore();
    await reread.setDefault("same", null, check);
    expect((await new GraphicsSettingsStore(disk).read()).teams.same).toBeUndefined();
  });
});

describe("graphics through the admin, live and replay routes", () => {
  let platform: Platform;
  let app: FastifyInstance;
  let viewerPin: string;

  beforeEach(async () => {
    viewerPin = mutableConfig.VIEWER_PIN;
    mutableConfig.VIEWER_PIN = "1234";
    platform = new Platform();
    await platform.start(AT.toISOString());
    app = Fastify();
    await app.register(graphicsRoutes);
    await app.register(scoreboardRoutes);
    await app.register(teamRoutes);
  });

  afterEach(async () => {
    await app.close();
    await platform.stop();
    mutableConfig.VIEWER_PIN = viewerPin;
  });

  const admin = (method: "GET" | "PUT" | "POST" | "DELETE", path = "", payload?: object) =>
    app.inject({ method, url: ROOT + path, headers: { "x-admin-token": createAdminToken() }, payload });
  const viewer = (url: string) =>
    app.inject({ url, headers: { Authorization: `Bearer ${createViewerToken()}` } });
  const schedule = (name: string, date = DECEMBER) =>
    matches.create({ date, ownTeamName: name, opponentName: "Gästerna" });

  it("validates local ownership, boundaries and authorisation before writing", async () => {
    const match = await schedule("F14");
    const team = match.ownTeam.id;
    const rule = { theme: "easter", from: DECEMBER, to: "2026-12-14" };
    expect((await app.inject({ method: "PUT", url: ROOT + "/club/default", payload: { theme: "easter" } })).statusCode).toBe(401);
    expect((await viewer(ROOT)).statusCode).toBe(401);
    expect((await admin("PUT", "/teams/missing/default", { theme: "easter" })).json().error).toBe("team_not_found");
    expect((await admin("PUT", "/matches/missing", { theme: "standard" })).json().error).toBe("match_not_found");
    expect((await admin("PUT", "/club/default", { theme: "custom", sponsor: true })).json().error).toBe("invalid_theme");
    expect((await admin("POST", "/club/intervals", { ...rule, from: "2026-02-30" })).json().error).toBe("invalid_date");
    expect((await admin("POST", "/club/intervals", { ...rule, to: "2026-12-11" })).json().error).toBe("invalid_interval");
    expect(platform.storage.files.has(GRAPHICS_KEY)).toBe(false);

    const saved = await admin("POST", "/club/intervals", { ...rule, sponsor: "unused" });
    expect(saved.statusCode).toBe(201);
    expect(saved.json()).toEqual({ ...rule, id: expect.any(String) });
    const id = saved.json().id;
    const before = platform.storage.files.get(GRAPHICS_KEY);
    expect((await admin("POST", "/club/intervals", { ...rule, from: rule.to })).json().error).toBe("overlapping_interval");
    expect(platform.storage.files.get(GRAPHICS_KEY)).toBe(before);
    expect((await admin("POST", "/club/intervals", { ...rule, from: "2026-12-15", to: "2026-12-15" })).statusCode).toBe(201);
    expect((await admin("POST", `/teams/${team}/intervals`, rule)).statusCode).toBe(201);
    expect((await admin("PUT", `/club/intervals/${id}`, { ...rule, theme: "christmas" })).json()).toMatchObject({ id, theme: "christmas" });
    expect((await admin("DELETE", `/club/intervals/${id}`)).statusCode).toBe(204);
    expect((await admin("DELETE", `/club/intervals/${id}`)).statusCode).toBe(404);
    await admin("PUT", "/club/default", { theme: "christmas" });
    await admin("PUT", `/teams/${team}/default`, { theme: "standard" });
    const simulated = await admin("POST", "/preview", { teamId: team, date: "2026-12-16", defaultTheme: null });
    expect(simulated.json()).toMatchObject({ theme: "christmas", source: "club-default" });
    const clubSimulation = await admin("POST", "/preview", { date: "2026-12-16", defaultTheme: "easter" });
    expect(clubSimulation.json()).toMatchObject({ theme: "easter", source: "club-default" });
    const menu = (await admin("GET")).json();
    expect(menu.settings).toMatchObject({ periodCard: false, club: { theme: "christmas" }, teams: { [team]: { theme: "standard" } } });
    expect(menu).toMatchObject({
      timezone: "Europe/Stockholm",
      themes: expect.arrayContaining([{ id: "standard", name: "Standard" }, { id: "christmas", name: "Jul" }, { id: "easter", name: "Påsk" }]),
      teams: expect.arrayContaining([expect.objectContaining({ id: team, name: "F14" })]),
      matches: [expect.objectContaining({ id: match.id, status: "planned" })],
    });
    expect(platform.processes.size).toBe(0);
    expect(platform.storage.vods).toEqual([]);
  });

  it("keeps two simultaneous choices after edits, process restart, another part and April replay", async () => {
    const first = await schedule("P12");
    const second = await schedule("F14");
    const explicit = await schedule("F18");
    await admin("PUT", "/club/default", { theme: "christmas" });
    const teamPath = `/teams/${second.ownTeam.id}`;
    const rule = (await admin("POST", teamPath + "/intervals", { theme: "easter", from: DECEMBER, to: DECEMBER })).json();
    expect((await admin("POST", "/preview", { matchId: second.id })).json()).toMatchObject({
      theme: "easter", source: "team-interval", ruleId: rule.id, locked: false,
    });
    expect((await admin("POST", "/preview", { matchId: second.id, date: "2026-12-13" })).json()).toMatchObject({
      theme: "christmas", source: "club-default",
    });
    await admin("PUT", `/matches/${explicit.id}`, { theme: "standard" });
    expect((await admin("POST", "/preview", { matchId: explicit.id })).json()).toMatchObject({ theme: "standard", source: "match" });
    const p12 = { name: "P12", deviceId: "camera-a", matchId: first.id };
    const f14 = { name: "F14", deviceId: "camera-b", matchId: second.id };
    const [a, b] = await Promise.all([platform.open(p12), platform.open(f14)]);
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    const aid = a.body.id as string;
    const bid = b.body.id as string;
    const graphics = (theme: string) => ({ theme, version: GRAPHIC_VERSION });
    const live = (id: string, after?: string) => viewer(`/api/streams/${id}/scoreboard${after ? `?after=${after}` : ""}`);

    expect((await app.inject({ url: `/api/streams/${aid}/scoreboard` })).statusCode).toBe(401);
    const firstLive = (await live(aid)).json();
    expect(firstLive).toEqual({
      teams: { own: "P12", opponent: "Gästerna" },
      graphics: graphics("christmas"), recordings: { [aid]: [] }, next: "1.0",
    });
    expect((await live(aid, firstLive.next)).json()).toEqual(firstLive);
    expect((await live(bid)).json().graphics).toEqual(graphics("easter"));
    expect((await admin("PUT", `/matches/${first.id}`, { theme: "standard" })).json().error).toBe("match_locked");
    await admin("PUT", "/club/default", { theme: "standard" });
    await admin("DELETE", teamPath + `/intervals/${rule.id}`);
    expect((await admin("POST", "/preview", { matchId: first.id, theme: "standard" })).json()).toMatchObject(
      { ...graphics("christmas"), locked: true, source: "locked" },
    );

    await saveStreamMeta(minio);
    streamMeta.clear();
    expect(await restoreStreamMeta(minio)).toEqual(expect.arrayContaining([aid, bid]));
    expect((await live(aid)).json().graphics).toEqual(graphics("christmas"));
    expect((await platform.pause(aid)).status).toBe(200);
    expect((await platform.resume(aid)).status).toBe(200);
    expect((await live(aid, firstLive.next)).json()).toMatchObject({ graphics: graphics("christmas"), next: "2.0" });
    await platform.end(aid);
    const continued = await platform.open({ ...p12, resumeStreamId: aid });
    expect(continued).toMatchObject({ status: 201 });
    const tail = continued.body.id as string;
    expect(platform.storage.vod(tail)).toMatchObject({ continues: aid, graphics: graphics("christmas") });
    await platform.end(tail);
    await platform.end(bid);

    vi.setSystemTime(new Date("2027-04-01T12:00:00Z"));
    const april = (await viewer(`/api/vod/${tail}/scoreboard`)).json();
    expect(april).toEqual({
      teams: firstLive.teams, graphics: graphics("christmas"), recordings: { [aid]: [], [tail]: [] },
    });
    expect((await app.inject({ url: `/api/vod/${tail}/scoreboard` })).statusCode).toBe(401);
    const { graphics: _omitted, ...old } = platform.storage.vod(bid);
    platform.storage.vods = platform.storage.vods.map((v) => v.id === bid ? old : v);
    expect((await viewer(`/api/vod/${bid}/scoreboard`)).json().graphics.theme).toBe("standard");
    await admin("PUT", `/matches/${explicit.id}`, { theme: null });
    expect((await admin("POST", "/preview", { matchId: explicit.id })).json()).toMatchObject({ theme: "standard", source: "club-default" });
    const next = await platform.open({ name: "F18", deviceId: "camera-c", matchId: explicit.id });
    expect((await live(next.body.id)).json().graphics).toEqual(graphics("standard"));
  });

  it("locks the period card setting into a new recording and retains it on rejoin and replay", async () => {
    const change = (enabled: unknown) => admin("PUT", "/period-card", { enabled });
    expect((await change("true")).statusCode).toBe(400);
    expect((await change(true)).json()).toEqual({ enabled: true });
    expect((await admin("GET")).json().settings.periodCard).toBe(true);
    expect((await new GraphicsSettingsStore(platform.storage).read()).periodCard).toBe(true);

    const match = await schedule("U12");
    const camera = { name: "U12", deviceId: "period-card", matchId: match.id };
    const start = await platform.open(camera);
    const id = start.body.id as string;
    const graphics = { theme: "standard", version: GRAPHIC_VERSION, periodCard: true };
    expect((await viewer(`/api/streams/${id}/scoreboard`)).json().graphics).toEqual(graphics);
    expect(platform.storage.vod(id).graphics).toEqual(graphics);

    expect((await change(false)).json()).toEqual({ enabled: false });
    await saveStreamMeta(minio);
    streamMeta.clear();
    await restoreStreamMeta(minio);
    expect((await viewer(`/api/streams/${id}/scoreboard`)).json().graphics).toEqual(graphics);
    await platform.end(id);
    const continued = await platform.open({ ...camera, resumeStreamId: id });
    const tail = continued.body.id as string;
    expect(platform.storage.vod(tail)).toMatchObject({ continues: id, graphics });
    expect((await viewer(`/api/vod/${tail}/scoreboard`)).json().graphics).toEqual(graphics);

    const nextMatch = await schedule("U13");
    const next = await platform.open({ ...camera, name: "U13", deviceId: "second-camera", matchId: nextMatch.id });
    expect(platform.storage.vod(next.body.id).graphics).toEqual({ theme: "standard", version: GRAPHIC_VERSION });
  });

  it("validates and saves the club's layout and keeps the locked layout across cameras and replay", async () => {
    const change = (layout: unknown) => admin("PUT", "/layout", { layout });
    const preview = (matchId: string) => admin("POST", "/preview", { matchId });
    const live = (id: string) => viewer(`/api/streams/${id}/scoreboard`);
    const match = await schedule("U12");
    expect((await admin("GET")).json().settings.layout).toBe("corner");
    expect((await preview(match.id)).json()).not.toHaveProperty("layout");
    expect((await app.inject({ method: "PUT", url: ROOT + "/layout", payload: { layout: "right" } })).statusCode).toBe(401);
    for (const invalid of ["left", null, undefined, true]) {
      expect((await change(invalid)).statusCode).toBe(400);
    }
    expect(platform.storage.files.has(GRAPHICS_KEY)).toBe(false);

    const [layoutChange, cardChange, themeChange] = await Promise.all([
      change("right"),
      admin("PUT", "/period-card", { enabled: true }),
      admin("PUT", "/club/default", { theme: "easter" }),
    ]);
    expect(layoutChange.json()).toEqual({ layout: "right" });
    expect(cardChange.statusCode).toBe(200);
    expect(themeChange.statusCode).toBe(200);
    const saved = { layout: "right", periodCard: true, club: { theme: "easter" } };
    expect((await admin("GET")).json().settings).toMatchObject(saved);
    expect(await new GraphicsSettingsStore(platform.storage).read()).toMatchObject(saved);

    const graphics = { theme: "easter", version: GRAPHIC_VERSION, periodCard: true, layout: "right" };
    expect((await preview(match.id)).json()).toMatchObject({ ...graphics, locked: false });
    const camera = { name: "U12", deviceId: "camera-a", matchId: match.id };
    const first = await platform.open(camera);
    const id = first.body.id as string;
    expect(first.status).toBe(201);
    expect((await live(id)).json().graphics).toEqual(graphics);
    expect(platform.storage.vod(id).graphics).toEqual(graphics);

    expect((await change("corner")).json()).toEqual({ layout: "corner" });
    expect((await preview(match.id)).json()).toMatchObject({ ...graphics, locked: true });
    const other = await platform.open({ ...camera, deviceId: "camera-b" });
    expect(other.status).toBe(201);
    expect((await live(other.body.id)).json().graphics).toEqual(graphics);
    await platform.end(id);
    const continued = await platform.open({ ...camera, resumeStreamId: id });
    expect(continued.status).toBe(201);
    expect(platform.storage.vod(continued.body.id)).toMatchObject({ continues: id, graphics });
    expect((await viewer(`/api/vod/${continued.body.id}/scoreboard`)).json().graphics).toEqual(graphics);

    const nextMatch = await schedule("U13");
    const next = await platform.open({ ...camera, name: "U13", matchId: nextMatch.id, deviceId: "camera-c" });
    expect(next.status).toBe(201);
    expect((await live(next.body.id)).json().graphics).toEqual({ theme: "easter", version: GRAPHIC_VERSION, periodCard: true });
  });

  it("keeps names out of rule identity and rejects a merge before it moves anything", async () => {
    const dropped = await schedule("U14");
    const remaining = await schedule("U15");
    const from = dropped.ownTeam.id;
    const into = remaining.ownTeam.id;
    const put = (id: string, theme: string | null) => admin("PUT", `/teams/${id}/default`, { theme });
    const preview = () => admin("POST", "/preview", { matchId: dropped.id });
    const merge = () => app.inject({ method: "POST", url: `/api/admin/teams/${into}/merge`, headers: ADMIN, payload: { from } });
    await put(from, "christmas");
    await put(into, "easter");
    await teams.update(from, { name: "U14 blå" });
    expect((await preview()).json()).toMatchObject({ theme: "christmas", source: "team-default" });
    expect(await merge()).toMatchObject({ statusCode: 409 });
    expect((await teams.get(from))?.name).toBe("U14 blå");
    expect((await preview()).json().theme).toBe("christmas");
    await put(from, null);
    expect((await merge()).statusCode).toBe(200);
    expect(await teams.get(from)).toBeNull();
    expect((await preview()).json()).toMatchObject({ theme: "easter", source: "team-default" });

    const match = await platform.open({ name: "U15", deviceId: "camera-c", matchId: remaining.id });
    const id = match.body.id as string;
    await platform.end(id);
    expect((await app.inject({ method: "DELETE", url: `/api/admin/teams/${into}`, headers: ADMIN })).statusCode).toBe(204);
    const recreated = await teams.create({ name: "U15", own: true });
    expect(recreated.id).not.toBe(into);
    expect((await admin("POST", "/preview", { teamId: recreated.id })).json().source).toBe("standard");
    await put(recreated.id, "christmas");
    expect((await preview()).json().source).toBe("standard");
    expect((await admin("GET")).json().settings.teams[into]).toBeUndefined();
    expect((await viewer(`/api/vod/${id}/scoreboard`)).json().graphics).toEqual({ theme: "easter", version: GRAPHIC_VERSION });
  });
});
