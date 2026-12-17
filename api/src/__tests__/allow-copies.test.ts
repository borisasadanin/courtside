/**
 * Whether a camera may save recordings outside the app (#283): off unless the
 * admin says otherwise, set when it is paired or later, and read by the camera.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { Platform } from "./film-fakes.js";
import { devices } from "../state.js";

let p: Platform;
beforeEach(async () => { p = new Platform(); await p.start(); });
afterEach(() => p.stop());

async function pair(body?: object) {
  const { body: code } = await p.call("POST", "/api/devices/pairing-code", body);
  return (await p.call("POST", "/api/devices/pair", { code: code.code, name: "Kamera" }, {})).body;
}
const self = (token: string) => p.call("GET", "/api/devices/self", undefined, { "x-device-token": token });
const listed = async () => (await p.call("GET", "/api/devices")).body as { id: string; allowCopies: boolean }[];

describe("copies outside the app", () => {
  it("are off for a camera, and for one paired before the setting", async () => {
    const camera = await pair();
    expect(camera.allowCopies).toBe(false);
    const [stored] = await p.storage.readDeviceIndex() as object[];
    expect(stored).not.toHaveProperty("allowCopies");
    expect((await self(camera.token)).body).toEqual({ id: expect.any(String), name: "Kamera", allowCopies: false });
    expect((await listed())[0].allowCopies).toBe(false);
  });

  it("come with the pairing code", async () => {
    const camera = await pair({ allowCopies: true });
    expect(camera.allowCopies).toBe(true);
    expect((await self(camera.token)).body.allowCopies).toBe(true);
  });

  it("come with an invite", async () => {
    const { invite } = await devices.createInvite("Anna");
    expect(invite.allowCopies).toBe(false);
    const made = await p.call("POST", "/api/devices/invites", { name: "Bo", allowCopies: true });
    expect(made.status).toBeLessThan(300);
    const { code } = await devices.createInvite("Cia", true);
    const camera = await p.call("POST", "/api/devices/pair", { code, name: "iPhone" }, {});
    expect(camera.body).toMatchObject({ name: "Cia", allowCopies: true });
  });

  it("can be switched on and off afterwards, without touching the name", async () => {
    const camera = await pair();
    const { id } = (await self(camera.token)).body;
    expect((await p.call("PATCH", `/api/devices/${id}`, { allowCopies: true })).status).toBe(200);
    expect((await self(camera.token)).body).toEqual({ id, name: "Kamera", allowCopies: true });
    await p.call("PATCH", `/api/devices/${id}`, { name: "Läktaren" });
    expect((await self(camera.token)).body).toEqual({ id, name: "Läktaren", allowCopies: true });
    await p.call("PATCH", `/api/devices/${id}`, { name: "Golvet", allowCopies: false });
    expect((await self(camera.token)).body).toEqual({ id, name: "Golvet", allowCopies: false });
  });

  it("take only yes or no, and only from the admin", async () => {
    const camera = await pair();
    const { id } = (await self(camera.token)).body;
    expect((await p.call("PATCH", `/api/devices/${id}`, { allowCopies: "ja" })).status).toBe(400);
    expect((await p.call("PATCH", `/api/devices/${id}`, {})).status).toBe(400);
    expect((await p.call("PATCH", `/api/devices/${id}`, { name: "", allowCopies: true })).status).toBe(400);
    expect((await p.call("PATCH", `/api/devices/${id}`, { allowCopies: true }, { "x-device-token": camera.token })).status).toBe(401);
    expect((await p.call("POST", "/api/devices/pairing-code", { allowCopies: 1 })).status).toBe(400);
    expect((await self(camera.token)).body.allowCopies).toBe(false);
  });

  it("are not told to a camera that is not paired any more", async () => {
    const camera = await pair();
    await devices.revoke((await self(camera.token)).body.id);
    expect((await self(camera.token)).status).toBe(401);
    expect((await p.call("GET", "/api/devices/self", undefined, {})).status).toBe(401);
  });
});
