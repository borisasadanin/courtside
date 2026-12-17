/**
 * A match that is filmed but not broadcast (#300): viewers are told it comes
 * afterwards, until it is there.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { Platform } from "./film-fakes.js";
import { hashToken } from "../devices.js";

vi.mock("../mp4-converter.js", () => ({ extractSegmentFrame: vi.fn(async () => Buffer.from("jpg")) }));

let p: Platform;
beforeEach(async () => { p = new Platform(); await p.start(); });
afterEach(() => p.stop());

const teams = { ownTeamName: "Hemmalaget", opponentName: "Gästerna" };
const match = async (id: string) => (await p.call("GET", `/api/matches/${id}`)).body;
const recordingOnly = (body: object) => p.call("PUT", "/api/broadcast/recording-only", body);

describe("a match that is not broadcast", () => {
  it("is marked by the admin, and can be unmarked", async () => {
    const made = await p.call("POST", "/api/admin/matches", { date: "2026-12-12", ...teams, notLive: true });
    expect(made.body.notLive).toBe(true);
    expect((await match(made.body.id)).notLive).toBe(true);
    // Another change leaves it
    await p.call("PUT", `/api/admin/matches/${made.body.id}`, { venue: "Sporthallen" });
    expect((await match(made.body.id)).notLive).toBe(true);
    await p.call("PUT", `/api/admin/matches/${made.body.id}`, { notLive: false });
    expect(await match(made.body.id)).not.toHaveProperty("notLive");
    expect((await p.call("PUT", `/api/admin/matches/${made.body.id}`, { notLive: "ja" })).status).toBe(400);
  });

  it("is marked by the camera on the match it picked", async () => {
    const id = await p.match();
    expect(await match(id)).not.toHaveProperty("notLive");
    expect(await recordingOnly({ on: true, matchId: id })).toMatchObject({ status: 200, body: { matchId: id } });
    expect(await match(id)).toMatchObject({ notLive: true, adminNotLive: false });
    await p.call("PUT", `/api/admin/matches/${id}`, { venue: "Sporthallen" });
    await recordingOnly({ on: false, matchId: id });
    expect(await match(id)).not.toHaveProperty("notLive");
  });

  it("is found, or made, by its teams", async () => {
    const id = await p.match();
    const found = await recordingOnly({ on: true, team: "Hemmalaget", opponent: "Gästerna" });
    expect(found.body.matchId).toBe(id);
    const made = await recordingOnly({ on: true, team: "Hemmalaget", opponent: "Bortalaget" });
    expect(made.body.matchId).not.toBe(id);
    expect((await match(made.body.matchId)).notLive).toBe(true);
    // Taking it back never makes a match
    expect((await recordingOnly({ on: false, team: "Hemmalaget", opponent: "Nykomlingarna" })).status).toBe(404);
  });

  it("says nothing of it once the match is live or has a replay", async () => {
    const id = await p.match();
    await recordingOnly({ on: true, matchId: id });
    const stream = (await p.open({ name: "Kamera", deviceId: "phone-1", matchId: id })).body.id;
    expect(await match(id)).toMatchObject({ status: "live" });
    expect(await match(id)).not.toHaveProperty("notLive");
    await p.film(stream, 20);
    await p.end(stream);
    expect(await match(id)).toMatchObject({ status: "ended" });
    expect(await match(id)).not.toHaveProperty("notLive");
  });

  it("takes only a camera's or an admin's word, and an answer of yes or no", async () => {
    const id = await p.match();
    expect((await p.call("PUT", "/api/broadcast/recording-only", { on: true, matchId: id }, {})).status).toBe(401);
    expect((await recordingOnly({ matchId: id })).status).toBe(400);
    expect((await recordingOnly({ on: true, matchId: "unknown" })).status).toBe(404);
  });
});

describe("\"Sluta sända, fortsätt spela in\" (#300)", () => {
  const broadcast = async (matchId: string, deviceId = "phone-1") => {
    const { id } = (await p.open({ name: "Kamera", deviceId, matchId })).body;
    await p.film(id, 20);
    await p.end(id);
    return id as string;
  };

  it("tells viewers of the ended match that the rest comes, for at most 14 days", async () => {
    const id = await p.match();
    await broadcast(id);
    expect(await match(id)).not.toHaveProperty("restLater");
    p.wait(5);
    await recordingOnly({ on: true, matchId: id });
    expect(await match(id)).toMatchObject({ status: "ended", restLater: true });
    expect(await match(id)).not.toHaveProperty("notLive");
    // The admin corrects the venue: the form also says that it is not a match put up afterwards
    await p.call("PUT", `/api/admin/matches/${id}`, { venue: "Sporthallen", notLive: false });
    expect((await match(id)).restLater).toBe(true);
    p.wait(14 * 24 * 3600 - 60);
    expect((await match(id)).restLater).toBe(true);
    p.wait(120);
    expect(await match(id)).not.toHaveProperty("restLater");
  });

  it("is over when it is broadcast again, taken back, or the film is deleted", async () => {
    const id = await p.match();
    await broadcast(id);
    p.wait(5);
    await recordingOnly({ on: true, matchId: id });
    p.wait(60);
    const again = await broadcast(id, "phone-2");
    expect(await match(id)).toMatchObject({ status: "ended" });
    expect(await match(id)).not.toHaveProperty("restLater");
    p.wait(5);
    await recordingOnly({ on: true, matchId: id });
    expect((await match(id)).restLater).toBe(true);
    await recordingOnly({ on: false, matchId: id });
    expect(await match(id)).not.toHaveProperty("restLater");
    await recordingOnly({ on: true, matchId: id });
    for (const film of (await match(id)).recordingIds) await p.call("DELETE", `/api/vod/${film}`);
    expect(again).toBeTruthy();
    expect(await match(id)).toMatchObject({ status: "planned" });
    expect(await match(id)).not.toHaveProperty("notLive");
  });

  it("is over when the replay is made from the phone's recording", async () => {
    const id = await p.match();
    const stream = await broadcast(id);
    // One made before says nothing of what is filmed now
    await p.storage.updateVodEntry(stream, { localRecording: { id: "x", at: p.iso() } });
    p.wait(5);
    await recordingOnly({ on: true, matchId: id });
    expect((await match(id)).restLater).toBe(true);
    p.wait(600);
    await p.storage.updateVodEntry(stream, { localRecording: { id: "x", at: p.iso() } });
    expect(await match(id)).not.toHaveProperty("restLater");
  });
});

describe("independent camera notices (#312, #313, #315)", () => {
  const first = "00000000-0000-4000-8000-000000000001";
  const second = "00000000-0000-4000-8000-000000000002";

  it.each([true, false])("withdraws on the recording date, another match tomorrow: %s", async (tomorrow) => {
    const typed = { team: "Hemmalaget", opponent: "Gästerna" };
    const old = { ...typed, matchDate: "2026-12-12", recordingId: first };
    const id = (await recordingOnly({ ...old, on: true })).body.matchId;
    p.wait(86400);
    const next = tomorrow && (await recordingOnly({ ...typed, recordingId: second, on: true })).body.matchId;
    expect((await recordingOnly({ ...old, on: false })).body.matchId).toBe(id);
    expect(await match(id)).not.toHaveProperty("notLive");
    if (next) expect((await match(next)).notLive).toBe(true);
  });

  it.each([["a", "b"], ["b", "a"]])("only withdraws the word of camera %s, leaving %s", async (one, two) => {
    const matchId = await p.match();
    await p.storage.writeDeviceIndex(["a", "b"].map((id) => ({ id, name: id, tokenHash: hashToken(id), createdAt: p.iso() })));
    const tell = (id: string, on: boolean) =>
      p.call("PUT", "/api/broadcast/recording-only", { on, matchId }, { "x-device-token": id });
    expect((await tell("a", true)).status).toBe(200);
    expect((await tell("b", true)).status).toBe(200);
    expect((await tell(one, false)).status).toBe(200);
    expect((await match(matchId)).notLive).toBe(true);
    await tell(two, false);
    expect(await match(matchId)).not.toHaveProperty("notLive");
  });

  it("keeps the administrator's choice and a newer recording by the same camera", async () => {
    const matchId = await p.match();
    const tell = (recordingId: string, on: boolean) => recordingOnly({ matchId, recordingId, on });
    await tell(first, true);
    await tell(second, true);
    await tell(first, false);
    await tell(first, false);
    expect((await match(matchId)).notLive).toBe(true);
    await tell(second, false);
    expect(await match(matchId)).not.toHaveProperty("notLive");
    await p.call("PUT", `/api/admin/matches/${matchId}`, { notLive: true });
    await tell(first, true);
    await tell(first, false);
    expect(await match(matchId)).toMatchObject({ notLive: true, adminNotLive: true });
  });
});
