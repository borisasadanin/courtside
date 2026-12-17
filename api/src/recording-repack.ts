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
import { appendFile, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { impossibleSizes, raiseOffsets } from "./recording-mp4.js";
import { evenCounters, measure, type SegmentMeasure } from "./recording-ts.js";
import { giveWay, hasRoom, saysServerTrouble } from "./server-trouble.js";

const require = createRequire(import.meta.url);
const ffmpegPath: string = require("ffmpeg-static");

/** A piece takes well under a second; more than this and something is stuck. */
const TIMEOUT_MS = 2 * 60_000;
/** Added to every timestamp: sound may begin just before a part's time 0, and TS has no negative times. */
export const TS_OFFSET_SECONDS = 10;

/**
 * The piece itself cannot be used. Anything else thrown here is the server's
 * trouble (no room, no memory, a killed ffmpeg), and worth another try: the
 * phone may have the only copy there is.
 */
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
  // Both the copy read from and what comes out of it, which is about as large.
  const room = 3 * (init.length + piece.length);
  if (!(await hasRoom(dir, room))) throw new Error("för lite plats på servern för att packa om en bit");
  const unreadable = impossibleSizes(piece, "counts");
  if (unreadable) throw new BadPiece(unreadable);
  let raised: number;
  try {
    raised = raiseOffsets(init, piece);
  } catch (err) {
    throw new BadPiece((err as Error).message);
  }
  await writeFile(input, init);
  await appendFile(input, piece);
  // Asking for more memory than there is may be the piece's doing.
  const trouble = (what: string): Error => {
    const impossible = impossibleSizes(piece);
    return impossible ? new BadPiece(impossible) : new Error(what);
  };
  const { code, stderr } = await run([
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
  ]).catch((err: Error) => { throw trouble(err.message); });
  // ffmpeg may end well although not everything could be written, and end badly
  // for reasons that have nothing to do with the piece.
  if (!(await hasRoom(dir, room - piece.length))) throw new Error("för lite plats på servern för att packa om en bit");
  if (saysServerTrouble(stderr)) throw trouble(`servern hade inte plats eller minne: ${lastLines(stderr)}`);
  if (code !== 0) throw new BadPiece(lastLines(stderr) || `ffmpeg avslutades med ${code}`);
  await rm(input, { force: true });

  const names = (await readdir(dir)).filter((f) => f.endsWith(".ts")).sort();
  // The list is finished last of all: without its end, something stopped ffmpeg on the way.
  const list = await readFile(join(dir, "index.m3u8"), "utf8").catch(() => "");
  if (names.length > 0 && !list.includes("#EXT-X-ENDLIST")) throw new Error("ffmpeg blev inte färdig");

  const found: { data: Buffer; m: SegmentMeasure }[] = [];
  for (const name of names) {
    const raw = await readFile(join(dir, name));
    // ffmpeg writes whole packets whatever it reads: one cut short was not written to the end.
    if (raw.length % 188 !== 0) throw new Error(`${name} blev inte helt skriven`);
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

function lastLines(stderr: string): string {
  return stderr.trim().split("\n").slice(-3).join(" ");
}

function run(args: string[]): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, args, { stdio: ["ignore", "ignore", "pipe"] });
    giveWay(child);
    let stderr = "";
    child.stderr.on("data", (d: Buffer) => { stderr = (stderr + d.toString()).slice(-4000); });
    const timer = setTimeout(() => child.kill("SIGKILL"), TIMEOUT_MS);
    child.on("error", (err) => { clearTimeout(timer); reject(err); });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      // Killed from outside (out of memory, a shutdown) says nothing about the piece.
      if (signal || code === null || (code > 128 && code < 160)) return reject(new Error(`ffmpeg avbröts (${signal ?? code})`));
      resolve({ code, stderr });
    });
  });
}
