/**
 * A piece from the camera app's own recorder (#255): Apple's writer, at the
 * lowest quality, with a still picture and a quiet tone (a synthetic camera:
 * a bar that moves, and every fifth second a white flash and a loud tone).
 * ffmpeg's own pieces are fuller, and did not show what this one did.
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { convertSegmentsToMp4 } from "../mp4-converter.js";
import { repackPiece, type RepackedSegment } from "../recording-repack.js";

const ffmpeg: string = createRequire(import.meta.url)("ffmpeg-static");
const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/camera-app/${name}`, import.meta.url));

let dir: string;
let segments: RepackedSegment[];
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "camera-piece-"));
  segments = await repackPiece(fixture("init.mp4"), fixture("00001.m4s"), join(dir, "out"));
}, 30_000);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** When each packet of a file is played, in seconds, per stream. */
function times(file: string): { video: number[]; audio: number[] } {
  const run = spawnSync(ffmpeg, ["-v", "error", "-i", file, "-map", "0:v:0", "-map", "0:a:0", "-c", "copy", "-copyts", "-f", "framecrc", "-"]);
  expect(run.status).toBe(0);
  const text = run.stdout.toString();
  const base = [...text.matchAll(/^#tb \d: (\d+)\/(\d+)/gm)].map((m) => Number(m[1]) / Number(m[2]));
  const of = (stream: number) => [...text.matchAll(/^(\d), +-?\d+, +(-?\d+),/gm)].filter((m) => Number(m[1]) === stream).map((m) => Number(m[2]) * base[stream]);
  return { video: of(0), audio: of(1) };
}

const steps = (t: number[]) => t.slice(1).map((x, i) => x - t[i]);

it("is repackaged whole, though hardly any sound goes on into a second packet", () => {
  expect(segments.map((s) => s.frames)).toEqual([60, 60, 60, 60, 60]);
  expect(segments[0].start).toBeCloseTo(0.0433, 3);
  for (const s of segments) expect(s.duration).toBeCloseTo(2, 3);
  expect(segments.reduce((sum, s) => sum + s.sound, 0)).toBeCloseTo(469 * 1024 / 48000, 3);
});

it("is a highlight without holes where one segment ends and the next begins", async () => {
  const name = (i: number) => `ab12cd34/p1002_b2a77583_000010${i}.ts`;
  const file = join(dir, "clip.mp4");
  writeFileSync(file, await convertSegmentsToMp4(segments.slice(0, 4).map((s, i) => ({ key: name(i), data: s.data }))));
  const { video, audio } = times(file);
  expect(video).toHaveLength(240);
  for (const step of steps(video)) expect(Math.abs(step - 1 / 30)).toBeLessThan(0.001);
  for (const step of steps(audio)) expect(Math.abs(step - 1024 / 48000)).toBeLessThan(0.001);
});

it("is joined with nothing that does not run on from it", async () => {
  // The segment between them is missing, so ffmpeg has to place the second one
  const file = join(dir, "gap.mp4");
  const some = [0, 1, 3, 4].map((i) => ({ key: `ab12cd34/p1002_b2a77583_000010${i}.ts`, data: segments[i].data }));
  writeFileSync(file, await convertSegmentsToMp4(some));
  const { video } = times(file);
  expect(video).toHaveLength(240);
  expect(Math.max(...steps(video))).toBeLessThan(0.1);
});
