/**
 * Repackaging a phone's pieces (#258, #289): each in its own run, and still one
 * film. The ten-minute version of this was run by hand, also with recordings
 * from Apple's own writer; see recording-repack.ts.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BadPiece, repackPiece, type RepackedSegment } from "../recording-repack.js";
import { evenCounters, measure } from "../recording-ts.js";
import { raiseOffsets } from "../recording-mp4.js";
import { filmPart, FPS, watchFiles } from "./recording-fakes.js";

let dir: string;
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), "repack-test-")); });
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function repackAll(part: Awaited<ReturnType<typeof filmPart>>, order = part.pieces.map((_, i) => i)): Promise<RepackedSegment[][]> {
  const out: RepackedSegment[][] = [];
  writeFileSync(join(dir, "init"), part.init);
  for (const i of order) {
    writeFileSync(join(dir, "piece"), part.pieces[i].data);
    out[i] = await repackPiece(join(dir, "init"), join(dir, "piece"), join(dir, "out"));
    rmSync(join(dir, "out"), { recursive: true });
  }
  return out;
}

function playlist(segments: RepackedSegment[]): [string, Buffer | string][] {
  const name = (i: number) => `${String(i).padStart(5, "0")}.ts`;
  return [
    ...segments.map((s, i): [string, Buffer] => [name(i), s.data]),
    ["index.m3u8", ["#EXTM3U", "#EXT-X-VERSION:3", "#EXT-X-PLAYLIST-TYPE:VOD", "#EXT-X-TARGETDURATION:4", "#EXT-X-MEDIA-SEQUENCE:0",
      ...segments.flatMap((s, i) => [`#EXTINF:${s.duration.toFixed(6)},`, name(i)]), "#EXT-X-ENDLIST", ""].join("\n")],
  ];
}

/** Every stream's counters over several segments, as a player meets them. */
function counterBreaks(segments: Buffer[]): number {
  const last = new Map<number, number>();
  let breaks = 0;
  for (const ts of segments) {
    for (let at = 0; at < ts.length; at += 188) {
      if (!(ts[at + 3] & 0x10)) continue;
      const pid = ((ts[at + 1] & 0x1f) << 8) | ts[at + 2];
      const n = ts[at + 3] & 15;
      if (last.has(pid) && ((last.get(pid)! + 1) & 15) !== n) breaks++;
      last.set(pid, n);
    }
  }
  return breaks;
}

describe("repackPiece", () => {
  it.each([
    { name: "48 kHz", rate: 48000, bframes: 0 },
    { name: "44.1 kHz, B-frames", rate: 44100, bframes: 2 },
  ])("gives one film without seams: $name", async ({ rate, bframes }) => {
    const part = await filmPart({ from: 0, seconds: 34, rate, bframes });
    // Out of order, as when the highlights' pieces come first.
    const pieces = await repackAll(part, [2, 0, 3, 1]);
    const segments = pieces.flat();
    expect(segments).toHaveLength(17);

    for (let i = 1; i < segments.length; i++) {
      expect(segments[i].start).toBeCloseTo(segments[i - 1].start + segments[i - 1].duration, 3);
    }
    expect(segments.reduce((sum, s) => sum + s.frames, 0)).toBe(34 * FPS);
    expect(counterBreaks(segments.map((s) => s.data))).toBe(0);

    const seen = await watchFiles(playlist(segments));
    expect(seen.complaints.replace(/.*reorder buffer.*\n/g, "")).toBe("");
    // Every picture once, in order
    expect(seen.pictures.map((p) => Math.round(p.at * FPS))).toEqual(Array.from({ length: 34 * FPS }, (_, i) => i));
    // All the sound, and no drift
    expect(Math.abs(seen.soundSeconds - 34)).toBeLessThan(0.06);
    expect(seen.beeps).toHaveLength(34);
    const off = seen.beeps.map((b, i) => b - i);
    expect(Math.max(...off) - Math.min(...off)).toBeLessThan(0.002);
  }, 60_000);

  it("a piece that is not video gives nothing, or is refused as a bad piece", async () => {
    const part = await filmPart({ from: 0, seconds: 4 });
    writeFileSync(join(dir, "init"), part.init);
    writeFileSync(join(dir, "piece"), Buffer.alloc(5000, 7));
    expect(await repackPiece(join(dir, "init"), join(dir, "piece"), join(dir, "noise"))).toEqual([]);
    writeFileSync(join(dir, "init"), Buffer.alloc(800, 7));
    writeFileSync(join(dir, "piece"), part.pieces[0].data);
    await expect(repackPiece(join(dir, "init"), join(dir, "piece"), join(dir, "bad"))).rejects.toBeInstanceOf(BadPiece);
  }, 30_000);
});

describe("a piece whose header is damaged", () => {
  it("is a bad piece, though ffmpeg says that memory is out", async () => {
    const { init, pieces: [{ data }] } = await filmPart({ from: 0, seconds: 10 });
    writeFileSync(join(dir, "init"), init);
    const outcome = async (change: (b: Buffer, trun: number) => void) => {
      const b = Buffer.from(data);
      change(b, b.indexOf("trun") + 4);
      writeFileSync(join(dir, "piece"), b);
      const result = await repackPiece(join(dir, "init"), join(dir, "piece"), join(dir, "damaged")).then((s) => s.length, (e: Error) => e);
      rmSync(join(dir, "damaged"), { recursive: true, force: true });
      return result;
    };
    expect(await outcome(() => {})).toBe(5);
    // As many pictures as fit in 32 bits
    expect(await outcome((b, trun) => b.writeUInt32BE(0x7ffffff0, trun + 4))).toBeInstanceOf(BadPiece);
    // The first picture's size, with and without a time of its own before it
    expect(await outcome((b, trun) => {
      const flags = b.readUInt32BE(trun) & 0xffffff;
      expect(flags & 0x200).toBeTruthy();
      b.writeUInt32BE(0x7ffffff0, trun + 8 + (flags & 1 ? 4 : 0) + (flags & 4 ? 4 : 0) + (flags & 0x100 ? 4 : 0));
    })).toBeInstanceOf(BadPiece);
  }, 30_000);
});

describe("evenCounters", () => {
  it("ends every stream on a whole turn without changing what is in it", async () => {
    const [segments] = await repackAll(await filmPart({ from: 0, seconds: 4 }));
    for (const { data } of segments) {
      const counts = new Map<number, number>();
      for (let at = 0; at < data.length; at += 188) {
        if (data[at + 3] & 0x10) counts.set(((data[at + 1] & 0x1f) << 8) | data[at + 2], (counts.get(((data[at + 1] & 0x1f) << 8) | data[at + 2]) ?? 0) + 1);
      }
      expect([...counts.values()].every((n) => n % 16 === 0)).toBe(true);
      // Doing it again adds nothing.
      expect(evenCounters(data).equals(data)).toBe(true);
      expect(measure(data)).toMatchObject({ videoFrames: 60 });
    }
  }, 30_000);

  /** A packet of sound: the start of a PES, or the rest of one, with so much payload. */
  const sound = (start: boolean, size: number, fill: number) => {
    const p = Buffer.alloc(188, 0xff);
    p.set([0x47, (start ? 0x40 : 0) | 1, 1, size < 184 ? 0x30 : 0x10]);
    if (size < 184) p[4] = 183 - size;
    if (size < 183) p[5] = 0;
    p.fill(fill, 188 - size);
    if (start) p.set([0, 0, 1, 0xc0, 0, 0, 0x80, 0x80, 5, 0x21, 0, 1, 0, 1], 188 - size);
    return p;
  };
  /** The payloads put together again, divided where a new PES begins. */
  const units = (ts: Buffer) => {
    const out: Buffer[][] = [];
    for (let at = 0; at < ts.length; at += 188) {
      const size = ts[at + 3] & 0x20 ? 183 - ts[at + 4] : 184;
      if (ts[at + 1] & 0x40) out.push([]);
      out.at(-1)!.push(ts.subarray(at + 188 - size, at + 188));
    }
    return out;
  };
  const whole = (ts: Buffer) => units(ts).map((u) => Buffer.concat(u).toString("hex"));

  // As the camera app's recordings are at low quality: nearly every frame of
  // sound fits in one packet, and the only rest of one is a few bytes.
  it.each([
    { name: "the only rest is small", packets: [sound(true, 182, 1), sound(false, 9, 2), ...[3, 4, 5].map((n) => sound(true, 170, n))] },
    { name: "there are only small rests", packets: [sound(true, 30, 1), sound(false, 6, 2), sound(false, 8, 3), sound(false, 5, 4)] },
    { name: "there is no rest at all", packets: [1, 2, 3].map((n) => sound(true, 100, n)) },
  ])("makes a whole turn when $name", ({ packets }) => {
    const before = Buffer.concat(packets);
    const after = evenCounters(before);
    expect(after.length / 188).toBe(16);
    expect(Array.from({ length: 16 }, (_, i) => after[i * 188 + 3] & 15)).toEqual(Array.from({ length: 16 }, (_, i) => i));
    expect(whole(after)).toEqual(whole(before));
    // The header with the time in it is in one packet
    for (const [first] of units(after)) expect(first.length).toBeGreaterThanOrEqual(14);
  });

  it("leaves the counter short of a turn rather than refuse ten seconds of a match", () => {
    const before = Buffer.concat([sound(true, 14, 1), sound(false, 2, 2)]);
    const after = evenCounters(before);
    expect(after.length / 188).toBe(3);
    expect(whole(after)).toEqual(whole(before));
  });

  it("refuses what is not transport stream", () => {
    expect(() => evenCounters(Buffer.alloc(188, 1))).toThrow();
    expect(() => measure(Buffer.alloc(100, 0x47))).toThrow();
  });
});

describe("raiseOffsets", () => {
  const box = (type: string, ...content: Buffer[]) => {
    const body = Buffer.concat(content);
    const head = Buffer.alloc(8);
    head.writeUInt32BE(body.length + 8);
    head.write(type, 4, "latin1");
    return Buffer.concat([head, body]);
  };
  const ints = (...n: number[]) => { const b = Buffer.alloc(n.length * 4); n.forEach((v, i) => b.writeInt32BE(v, i * 4)); return b; };
  const init = box("moov", box("trak", box("tkhd", ints(0, 0, 0, 1)), box("mdia", box("mdhd", ints(0, 0, 0, 600)))));
  /** As Apple writes it: trun version 1 with signed offsets, 600 ticks per second. */
  const piece = (...offsets: number[]) =>
    box("moof", box("traf", box("tfhd", ints(0, 1)), box("trun", ints(0x01000800, offsets.length, ...offsets))));

  it("raises Apple's negative offsets by the same amount in a lively piece and a calm one", () => {
    const lively = piece(0, 60, 0, -40, -20);
    const calm = piece(0, 20, -20);
    expect(raiseOffsets(init, lively)).toBeCloseTo(0.1);
    expect(raiseOffsets(init, calm)).toBeCloseTo(0.1);
    expect(lively.equals(piece(60, 120, 60, 20, 40))).toBe(true);
    expect(calm.equals(piece(60, 80, 40))).toBe(true);
  });

  it("leaves a piece without them alone", () => {
    const plain = piece(0, 40, 20);
    expect(raiseOffsets(init, plain)).toBe(0);
    expect(plain.equals(piece(0, 40, 20))).toBe(true);
  });
});
