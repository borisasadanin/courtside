/**
 * MP4 Converter — remuxes .ts segments into a single MP4 file.
 *
 * Uses ffmpeg-static (no system ffmpeg required) with codec copy
 * (no re-encoding) so conversion takes < 1 second for ~10s clips.
 */
import { execFile } from "node:child_process";
import { writeFile, readFile, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import crypto from "node:crypto";


// ffmpeg-static exports the path to the ffmpeg binary
import { createRequire } from "node:module";
import { absoluteLogoUrl } from "./club-config.js";
import { measure } from "./recording-ts.js";
import { isPhoneSegment } from "./recording-timeline.js";
import { giveWay } from "./server-trouble.js";
const require = createRequire(import.meta.url);
const ffmpegPath: string = require("ffmpeg-static");

/** `background`: work nobody is waiting for, which must not be felt by a live match (#289). */
export interface ConvertOptions {
  background?: boolean;
}

function ffmpeg(args: string[], { background, timeout }: ConvertOptions & { timeout?: number } = {}): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = execFile(ffmpegPath, background ? ["-threads", "1", ...args] : args, {
      // Last in line it may take its time
      ...(timeout && { timeout: background ? timeout * 6 : timeout }),
    }, (err, stdout, stderr) => {
      if (err) reject(Object.assign(err, { stdout, stderr }));
      else resolve({ stdout, stderr });
    });
    if (background) giveWay(child);
  });
}

export interface SegmentInput {
  key: string;
  data: Buffer;
}

/** Cached club logo, fetched once from the configured logo URL. */
let cachedLogo: Buffer | null = null;

async function fetchLogo(): Promise<Buffer | null> {
  if (cachedLogo) return cachedLogo;
  const logoUrl = absoluteLogoUrl();
  if (!logoUrl) return null;
  try {
    const res = await fetch(logoUrl);
    if (!res.ok) return null;
    cachedLogo = Buffer.from(await res.arrayBuffer());
    return cachedLogo;
  } catch {
    return null;
  }
}

/**
 * Extract a single JPEG thumbnail frame from an MP4 buffer,
 * with an optional logo overlay in the bottom-right corner.
 * @param mp4 - The MP4 file as a Buffer
 * @param offsetFromEnd - Seconds before the end to grab the frame (default: 2)
 * @param options - Whether to let everything else go first
 * @returns JPEG image buffer
 */
export async function extractThumbnail(
  mp4: Buffer,
  offsetFromEnd = 2,
  options: ConvertOptions = {},
): Promise<Buffer> {
  const workDir = join(tmpdir(), `clip-thumb-${crypto.randomUUID().slice(0, 8)}`);
  await mkdir(workDir, { recursive: true });

  try {
    const inputPath = join(workDir, "input.mp4");
    const outputPath = join(workDir, "thumb.jpg");
    await writeFile(inputPath, mp4);

    // Probe duration via ffmpeg stderr
    const durationResult = await ffmpeg([
      "-i", inputPath,
      "-hide_banner",
    ], { ...options, timeout: 10_000 }).catch((err) => {
      const stderr = (err as { stderr?: string }).stderr || "";
      const match = stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
      if (match) {
        const h = parseFloat(match[1]);
        const m = parseFloat(match[2]);
        const s = parseFloat(match[3]);
        return { duration: h * 3600 + m * 60 + s };
      }
      return { duration: 0 };
    });

    const duration = "duration" in durationResult ? durationResult.duration : 8;
    const seekTo = Math.max(0, (duration as number) - offsetFromEnd);

    // Try to fetch logo for overlay
    const logo = await fetchLogo();
    const logoPath = join(workDir, "logo.png");
    if (logo) {
      await writeFile(logoPath, logo);
    }

    let usedOverlay = false;
    if (logo) {
      try {
        // Extract frame + overlay logo (100px wide, bottom-right with padding)
        await ffmpeg([
          "-y",
          "-ss", seekTo.toFixed(2),
          "-i", inputPath,
          "-i", logoPath,
          "-frames:v", "1",
          "-filter_complex",
          "[1:v]scale=100:-1[logo];[0:v][logo]overlay=W-w-20:H-h-16",
          "-q:v", "3",
          outputPath,
        ], { ...options, timeout: 15_000 });
        usedOverlay = true;
      } catch (overlayErr) {
        // Log and fall through to plain extraction
        console.warn("FFmpeg overlay failed, falling back to plain thumbnail:",
          (overlayErr as { stderr?: string }).stderr || String(overlayErr));
      }
    }

    if (!usedOverlay) {
      // Fallback: plain frame without logo
      await ffmpeg([
        "-y",
        "-ss", seekTo.toFixed(2),
        "-i", inputPath,
        "-frames:v", "1",
        "-q:v", "3",
        outputPath,
      ], { ...options, timeout: 10_000 });
    }

    return await readFile(outputPath);
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * The first frame of one .ts segment as a JPEG, at most `maxWidth` wide.
 *
 * For match covers and live pictures, which are shown on the site itself, so
 * unlike a clip thumbnail they carry no logo. A segment starts on a keyframe,
 * so only one frame is decoded: cheap enough to run every minute during a match.
 */
export async function extractSegmentFrame(segment: Buffer, maxWidth = 1280, options: ConvertOptions = {}): Promise<Buffer> {
  const workDir = join(tmpdir(), `frame-${crypto.randomUUID().slice(0, 8)}`);
  await mkdir(workDir, { recursive: true });

  try {
    const inputPath = join(workDir, "input.ts");
    const outputPath = join(workDir, "frame.jpg");
    await writeFile(inputPath, segment);

    await ffmpeg([
      "-y",
      "-i", inputPath,
      "-frames:v", "1",
      "-vf", `scale='min(${maxWidth},iw)':-2`,
      "-q:v", "4",
      outputPath,
    ], { ...options, timeout: 10_000 });

    return await readFile(outputPath);
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Put together the segments of a phone's recording that run on from one another.
 *
 * ffmpeg's concat places each file where it thinks that the one before it ended,
 * which leaves a hole of some 20 ms in the sound at every seam. The phone's
 * segments have one clock and unbroken counters (recording-ts.ts), so joined they
 * are one stream. The broadcast's are left to concat, as before.
 */
function joinPhoneSegments(segments: SegmentInput[]): Buffer[] {
  const out: Buffer[][] = [];
  let before: { videoEnd: number; audioEnd: number } | null = null;
  for (const { key, data } of segments) {
    let m: ReturnType<typeof measure> = null;
    if (isPhoneSegment(key.split("/").at(-1)!)) {
      try { m = measure(data); } catch { /* concat may still make something of it */ }
    }
    const runsOn = m && before && Math.abs(m.videoStart - before.videoEnd) < 0.005 && Math.abs(m.audioStart - before.audioEnd) < 0.005;
    if (runsOn) out.at(-1)!.push(data);
    else out.push([data]);
    before = m;
  }
  return out.map((run) => (run.length === 1 ? run[0] : Buffer.concat(run)));
}

/**
 * Convert an ordered list of .ts segment buffers into a single MP4 buffer.
 * Uses ffmpeg concat demuxer with -c copy (remux, no re-encoding).
 */
export async function convertSegmentsToMp4(
  segments: SegmentInput[],
  options: ConvertOptions = {},
): Promise<Buffer> {
  if (segments.length === 0) {
    throw new Error("No segments to convert");
  }

  // Create a unique temp directory for this conversion
  const workDir = join(tmpdir(), `clip-mp4-${crypto.randomUUID().slice(0, 8)}`);
  await mkdir(workDir, { recursive: true });

  try {
    // Write segments to temp files
    const segFiles: string[] = [];
    for (const [i, data] of joinPhoneSegments(segments).entries()) {
      const segPath = join(workDir, `seg${i}.ts`);
      await writeFile(segPath, data);
      segFiles.push(segPath);
    }

    // Create ffmpeg concat list
    const concatContent = segFiles.map((f) => `file '${f}'`).join("\n") + "\n";
    const concatPath = join(workDir, "concat.txt");
    await writeFile(concatPath, concatContent);

    // Output path
    const outputPath = join(workDir, "output.mp4");

    // Run ffmpeg: remux .ts segments into MP4
    await ffmpeg([
      "-y",
      "-f", "concat",
      "-safe", "0",
      "-i", concatPath,
      "-c", "copy",
      "-movflags", "+faststart",
      outputPath,
    ], options);

    // Read the resulting MP4
    return await readFile(outputPath);
  } finally {
    // Clean up temp directory
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}
