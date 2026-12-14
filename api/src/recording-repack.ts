/**
 * One piece of a phone's recording into the .ts segments a replay is made of
 * (#289). The picture is never re-encoded.
 *
 * Measured first (#258), with recordings written by Apple's own AVAssetWriter
 * and by ffmpeg, with and without B-frames, 48 and 44.1 kHz: ten minutes
 * repackaged piece by piece, each in its own run, decode with every picture in
 * place, no sound lost or doubled, and no drift. What makes it so:
 *
 *   - -copyts and no muxer delay: a segment's timestamps are the piece's own,
 *     moved by the same constant in every run, so the next run goes on exactly
 *     where this one ended.
 *   - Pictures stored out of order keep their place: see recording-mp4.ts.
 *   - Segments are cut at key frames, which every piece starts with.
 *   - Continuity counters, which no separate run can continue: see recording-ts.ts.
 */
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { setPriority } from "node:os";
import { appendFile, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { raiseOffsets } from "./recording-mp4.js";
import { evenCounters, measure, type SegmentMeasure } from "./recording-ts.js";

const require = createRequire(import.meta.url);
const ffmpegPath: string = require("ffmpeg-static");

/** A piece takes well under a second; more than this and something is stuck. */
const TIMEOUT_MS = 2 * 60_000;
/** Added to every timestamp: sound may begin just before a part's time 0, and TS has no negative times. */
export const TS_OFFSET_SECONDS = 10;

/** The piece itself cannot be used. Anything else thrown here is the server's trouble, and worth another try. */
export class BadPiece extends Error {}

export interface RepackedSegment {
  data: Buffer;
  /** Seconds from the part's time 0 to the first picture, and how long until the next segment's. */
  start: number;
  duration: number;
  frames: number;
  /** How much sound there is, in seconds. */
  sound: number;
}

/**
 * Repackage one piece. `dir` is an empty folder of the caller's, who removes it.
 * A piece without pictures gives no segments: Apple's writer may end a part
 * with one holding only the last few milliseconds of sound.
 */
export async function repackPiece(initPath: string, piecePath: string, dir: string): Promise<RepackedSegment[]> {
  await mkdir(dir, { recursive: true });
  // A piece can only be read together with its part's header.
  const input = join(dir, "in.mp4");
  const init = await readFile(initPath);
  const piece = await readFile(piecePath);
  let raised: number;
  try {
    raised = raiseOffsets(init, piece);
  } catch (err) {
    throw new BadPiece((err as Error).message);
  }
  await writeFile(input, init);
  await appendFile(input, piece);
  await run([
    "-hide_banner", "-nostdin", "-y", "-v", "error",
    "-copyts",
    // The file is opened twice so that the picture alone can be moved.
    ...(raised > 0 ? ["-itsoffset", String(-raised)] : []), "-i", input,
    "-i", input,
    "-map", "0:v:0", "-map", "1:a:0?",
    "-c", "copy", "-threads", "1",
    "-muxdelay", "0", "-muxpreload", "0", "-avoid_negative_ts", "disabled",
    "-output_ts_offset", String(TS_OFFSET_SECONDS),
    // Cut at the first key frame after each second: at every one, as the phone
    // makes them every other second.
    "-f", "hls", "-hls_time", "1", "-hls_list_size", "0",
    "-hls_segment_filename", join(dir, "%03d.ts"),
    join(dir, "index.m3u8"),
  ]);
  await rm(input, { force: true });

  const found: { data: Buffer; m: SegmentMeasure }[] = [];
  for (const name of (await readdir(dir)).filter((f) => f.endsWith(".ts")).sort()) {
    const raw = await readFile(join(dir, name));
    let m: SegmentMeasure | null;
    try {
      m = raw.length > 0 ? measure(raw) : null;
      if (m) found.push({ data: evenCounters(raw), m });
    } catch (err) {
      throw new BadPiece(`${name}: ${(err as Error).message}`);
    }
  }
  return found.map(({ data, m }, i) => ({
    data,
    start: round(m.videoStart - TS_OFFSET_SECONDS),
    duration: round((found[i + 1]?.m.videoStart ?? m.videoEnd) - m.videoStart),
    frames: m.videoFrames,
    sound: round(m.audioEnd - m.audioStart),
  }));
}

function round(seconds: number): number {
  return Math.round(seconds * 1e6) / 1e6;
}

function run(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, args, { stdio: ["ignore", "ignore", "pipe"] });
    if (child.pid) {
      // A live match must not notice.
      try { setPriority(child.pid, 19); } catch { /* not allowed here: run at normal priority */ }
    }
    let stderr = "";
    child.stderr.on("data", (d: Buffer) => { stderr = (stderr + d.toString()).slice(-4000); });
    const timer = setTimeout(() => child.kill("SIGKILL"), TIMEOUT_MS);
    child.on("error", (err) => { clearTimeout(timer); reject(err); });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (code === 0) return resolve();
      // Killed from outside (out of memory, a shutdown) says nothing about the piece.
      if (signal) return reject(new Error(`ffmpeg avbröts (${signal})`));
      reject(new BadPiece(stderr.trim().split("\n").slice(-3).join(" ") || `ffmpeg avslutades med ${code}`));
    });
  });
}
