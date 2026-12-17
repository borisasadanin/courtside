/**
 * A server in trouble must never be taken for a broken recording (#289): the
 * phone may have the only copy. ffmpeg is exchanged for one that does as a real
 * one does when the disk is full, memory is out or someone kills it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BadPiece, repackPiece } from "../recording-repack.js";
import { hasRoom, isServerTrouble } from "../server-trouble.js";

const script = vi.hoisted(() => ({ now: "", room: 1e12 }));
vi.mock("node:child_process", async (original) => {
  const real = await original<typeof import("node:child_process")>();
  return {
    ...real,
    spawn: (_cmd: string, args: string[], options: object) =>
      real.spawn("/bin/sh", ["-c", script.now, "ffmpeg", args.at(-1)!.replace(/\/[^/]+$/, "")], options as never),
  };
});
vi.mock("node:fs/promises", async (original) => ({
  ...(await original<typeof import("node:fs/promises")>()),
  statfs: async () => ({ bavail: script.room, bsize: 1 }),
}));

let dir: string;
beforeEach(() => {
  script.room = 1e12;
  dir = mkdtempSync(join(tmpdir(), "trouble-"));
  // raiseOffsets() finds nothing to raise in these
  writeFileSync(join(dir, "init"), Buffer.alloc(0));
  writeFileSync(join(dir, "piece"), Buffer.alloc(0));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const outcome = async () => {
  const err = await repackPiece(join(dir, "init"), join(dir, "piece"), join(dir, "out")).then(() => null, (e: Error) => e);
  return err === null ? "fine" : err instanceof BadPiece ? "bad piece" : "trouble";
};

describe("a piece that could not be repackaged", () => {
  it.each([
    ["the disk is full", `echo "av_interleaved_write_frame(): No space left on device" >&2; exit 228`],
    ["the disk is full and ffmpeg ends well", `head -c 1000 /dev/zero > "$1/000.ts"; echo "Error writing trailer: No space left on device" >&2; exit 0`],
    ["a segment is cut short", `head -c 1000 /dev/zero > "$1/000.ts"; echo "#EXT-X-ENDLIST" > "$1/index.m3u8"; exit 0`],
    ["the list is cut short", `head -c 188 /dev/zero > "$1/000.ts"; echo "#EXTM3U" > "$1/index.m3u8"; exit 0`],
    ["memory is out", `echo "Error: Cannot allocate memory" >&2; exit 1`],
    ["it is killed for memory", `kill -9 $$`],
    ["it is asked to stop", `echo "Exiting normally, received signal 15." >&2; exit 255`],
    ["a container's shell says it was killed", `exit 137`],
  ])("is the server's trouble when %s", async (_what, sh) => {
    script.now = sh;
    expect(await outcome()).toBe("trouble");
  });

  it("is the server's trouble when there is no room, whatever ffmpeg says", async () => {
    script.now = `echo "Invalid data found when processing input" >&2; exit 1`;
    script.room = 1000;
    expect(await outcome()).toBe("trouble");
    expect(await hasRoom(dir, 0)).toBe(false);
  });

  it("is a bad piece when nothing but the piece can be the reason", async () => {
    script.now = `echo "Invalid data found when processing input" >&2; exit 1`;
    expect(await outcome()).toBe("bad piece");
  });
});

describe("a highlight that could not be made", () => {
  it("is tried again when the command was killed or had no room, not when the picture is broken", () => {
    const failed = (more: object) => Object.assign(new Error("Command failed: ffmpeg"), { cmd: "ffmpeg", code: 1, killed: false, signal: null, stderr: "", ...more });
    expect(isServerTrouble(failed({ killed: true, signal: "SIGTERM", code: null }))).toBe(true);
    expect(isServerTrouble(failed({ stderr: "x.mp4: No space left on device" }))).toBe(true);
    expect(isServerTrouble(Object.assign(new Error("spawn"), { code: "ENOMEM" }))).toBe(true);
    expect(isServerTrouble(Object.assign(new Error("write"), { code: "ENOSPC" }))).toBe(true);
    expect(isServerTrouble(failed({ stderr: "Invalid data found when processing input" }))).toBe(false);
  });
});
