/**
 * For the tests of local recordings (#285–#298): storage in memory, and video
 * whose every picture says when it was filmed. Not a test file itself.
 *
 * The time code is in the picture as 16 black or white blocks, the number of
 * the picture since the match began, with a 17th telling who filmed it. So what
 * a replay or a clip shows can be read back from it, whatever its timestamps say.
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import type { HighlightClip, VodEntry } from "../types.js";
import type { Device } from "../devices.js";
import { hashToken } from "../devices.js";
import { assertOneThing } from "../minio.js";

const ffmpeg: string = createRequire(import.meta.url)("ffmpeg-static");

export const FPS = 30;
const BLOCK = 8;
const BLOCKS = 17;
const WIDTH = 160;
const HEIGHT = 96;

function notFound(key: string): Error {
  return Object.assign(new Error(`NoSuchKey ${key}`), { name: "NoSuchKey" });
}

/** MinioClient as the recordings use it, over a Map. `failing` makes calls to it fail. */
export function recordingStorage() {
  const files = new Map<string, Buffer>();
  const json = <T>(key: string, empty: T): T => (files.has(key) ? (JSON.parse(files.get(key)!.toString()) as T) : empty);
  const put = (key: string, value: unknown) => void files.set(key, Buffer.from(JSON.stringify(value)));
  const devices: Device[] = [];
  const s = {
    files,
    devices,
    failing: null as null | ((what: string, key: string) => void),
    /** Keys written, in order. */
    written: [] as string[],
    readFileIfExists: async (key: string) => {
      s.failing?.("read", key);
      return files.get(key)?.toString() ?? null;
    },
    readFile: async (key: string) => files.get(key)?.toString() ?? null,
    uploadBuffer: async (key: string, body: Buffer | string) => {
      s.failing?.("write", key);
      files.set(key, Buffer.from(body));
      s.written.push(key);
    },
    downloadBuffer: async (key: string) => {
      s.failing?.("read", key);
      if (!files.has(key)) throw notFound(key);
      return files.get(key)!;
    },
    downloadToFile: async (key: string, path: string) => {
      s.failing?.("read", key);
      if (!files.has(key)) throw notFound(key);
      await writeFile(path, files.get(key)!);
    },
    objectSize: async (key: string) => files.get(key)?.length ?? null,
    listSizes: async (prefix: string) => new Map([...files].filter(([k]) => k.startsWith(prefix)).map(([k, b]) => [k, b.length])),
    listKeys: async (prefix: string) => [...files.keys()].filter((k) => k.startsWith(prefix)),
    deleteObject: async (key: string) => void files.delete(key),
    deleteKeys: async (keys: string[]) => { for (const k of keys) files.delete(k); },
    deletePrefix: async (prefix: string) => {
      assertOneThing(prefix);
      let n = 0;
      for (const k of [...files.keys()]) if (k.startsWith(prefix) && files.delete(k)) n++;
      return n;
    },
    deleteVodFiles: (id: string) => s.deletePrefix(`${id}/`),
    presignPut: async (key: string, type: string, seconds: number) => `https://storage.example.com/${key}?type=${type}&for=${seconds}`,
    presignGet: async (key: string) => `https://storage.example.com/${key}`,
    readDeviceIndex: async () => devices,
    writeDeviceIndex: async () => {},
    readInviteIndex: async () => [],
    readStreamMetaIndex: async () => json<Record<string, unknown>>("stream-meta.json", {}),
    writeStreamMetaIndex: async (m: Record<string, unknown>) => put("stream-meta.json", m),
    get vods() { return json<VodEntry[]>("vod-index.json", []); },
    get clips() { return json<HighlightClip[]>("clips-index.json", []); },
    /** The recordings as they are, for a test that starts in the middle. */
    set vods(v: VodEntry[]) { put("vod-index.json", v); },
    vod: (id: string) => json<VodEntry[]>("vod-index.json", []).find((v) => v.id === id)!,
    readVodIndex: async () => json<VodEntry[]>("vod-index.json", []),
    addVodEntry: async (e: VodEntry) => put("vod-index.json", [...(await s.readVodIndex()), e]),
    updateVodEntry: async (id: string, update: Partial<VodEntry>) => {
      const all = await s.readVodIndex();
      if (!all.some((e) => e.id === id)) return false;
      put("vod-index.json", all.map((e) => (e.id === id ? { ...e, ...update } : e)));
      return true;
    },
    removeVodEntry: async (id: string) => {
      const all = await s.readVodIndex();
      put("vod-index.json", all.filter((e) => e.id !== id));
      return all.some((e) => e.id === id);
    },
    readClipsIndex: async () => json<HighlightClip[]>("clips-index.json", []),
    addClipEntry: async (c: HighlightClip) => put("clips-index.json", [...(await s.readClipsIndex()), c]),
    updateClipEntry: async (id: string, update: Partial<HighlightClip>) => {
      const all = await s.readClipsIndex();
      if (!all.some((c) => c.id === id)) return false;
      put("clips-index.json", all.map((c) => (c.id === id ? { ...c, ...update } : c)));
      return true;
    },
    removeClipEntries: async (match: (c: HighlightClip) => boolean) => {
      const all = await s.readClipsIndex();
      put("clips-index.json", all.filter((c) => !match(c)));
      return all.filter(match);
    },
    vodPlaylistKey: (id: string) => `${id}/index.m3u8`,
    clipManifestKey: (id: string, c: string) => `clips/${id}/${c}.m3u8`,
    clipMp4Key: (id: string, c: string) => `clips/${id}/${c}.mp4`,
    clipThumbnailKey: (id: string, c: string) => `clips/${id}/${c}.jpg`,
  };
  return s;
}
export type FakeStorage = ReturnType<typeof recordingStorage>;

/** A paired camera, and the header it signs in with. */
export function camera(storage: FakeStorage, id: string): { "x-device-token": string } {
  storage.devices.push({ id, name: id, tokenHash: hashToken(`token-${id}`), createdAt: new Date().toISOString() });
  return { "x-device-token": `token-${id}` };
}

// --- Filming ---

/** The moment the sound beeps, every second, for checking that it belongs to the picture. */
function sound(from: number, seconds: number, rate: number): Buffer {
  const pcm = Buffer.alloc(Math.round(seconds * rate) * 2);
  for (let i = 0; i < pcm.length / 2; i++) {
    const t = from + i / rate;
    const loud = (t + 1e-6) % 1 < 0.05;
    pcm.writeInt16LE(Math.round((loud ? 0.8 * Math.sin(2 * Math.PI * 1000 * t) : 0.02 * Math.sin(2 * Math.PI * 300 * t)) * 32000), i * 2);
  }
  return pcm;
}

export interface Shot {
  /** Seconds into the match. */
  from: number;
  seconds: number;
  by: "phone" | "broadcast";
  rate?: number;
  bframes?: number;
  silent?: boolean;
}

async function film(shot: Shot, args: string[], dir: string): Promise<void> {
  const rate = shot.rate ?? 48000;
  writeFileSync(join(dir, "sound.pcm"), sound(shot.from, shot.seconds, rate));
  const child = spawn(ffmpeg, [
    "-y", "-v", "error",
    "-f", "rawvideo", "-pix_fmt", "gray", "-s", `${WIDTH}x${HEIGHT}`, "-r", String(FPS), "-i", "pipe:0",
    ...(shot.silent ? [] : ["-f", "s16le", "-ar", String(rate), "-ac", "1", "-i", join(dir, "sound.pcm")]),
    "-pix_fmt", "yuv420p", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "20",
    "-bf", String(shot.bframes ?? 0), "-g", "60", "-keyint_min", "60", "-sc_threshold", "0",
    ...(shot.silent ? [] : ["-c:a", "aac", "-b:a", "64k", "-ac", "2"]),
    ...args,
  ], { stdio: ["pipe", "ignore", "pipe"] });
  let stderr = "";
  child.stderr!.on("data", (d: Buffer) => { stderr += d.toString(); });
  const closed = new Promise<number | null>((resolve) => child.on("close", resolve));
  const first = Math.round(shot.from * FPS);
  for (let n = first; n < first + Math.round(shot.seconds * FPS); n++) {
    const picture = Buffer.alloc(WIDTH * HEIGHT, 90 + (n % 40));
    for (let b = 0; b < BLOCKS; b++) {
      const on = b < 16 ? (n >> b) & 1 : shot.by === "phone" ? 1 : 0;
      for (let y = 32; y < 64; y++) picture.fill(on ? 235 : 16, y * WIDTH + b * BLOCK, y * WIDTH + (b + 1) * BLOCK);
    }
    if (!child.stdin!.write(picture)) await new Promise((r) => child.stdin!.once("drain", r));
  }
  child.stdin!.end();
  if ((await closed) !== 0) throw new Error(stderr);
}

async function inTemp<T>(work: (dir: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "rec-test-"));
  try {
    return await work(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A part as the phone keeps it: a header, and pieces of about 10 s. */
export function filmPart(shot: Omit<Shot, "by">): Promise<{ init: Buffer; pieces: { start: number; duration: number; data: Buffer }[] }> {
  return inTemp(async (dir) => {
    await film({ ...shot, by: "phone" }, [
      "-f", "hls", "-hls_segment_type", "fmp4", "-hls_time", "10", "-hls_list_size", "0", "-hls_playlist_type", "vod",
      "-hls_fmp4_init_filename", "init.mp4", "-hls_segment_filename", join(dir, "%05d.m4s"), join(dir, "index.m3u8"),
    ], dir);
    return {
      init: readFileSync(join(dir, "init.mp4")),
      pieces: readdirSync(dir).filter((f) => f.endsWith(".m4s")).sort().map((f, i, all) => ({
        start: i * 10,
        duration: i < all.length - 1 ? 10 : shot.seconds - i * 10,
        data: readFileSync(join(dir, f)),
      })),
    };
  });
}

/** One run of the broadcast: two-second segments, as the collector saves them. */
export function filmBroadcast(shot: Omit<Shot, "by">): Promise<{ duration: number; data: Buffer }[]> {
  return inTemp(async (dir) => {
    await film({ ...shot, by: "broadcast" }, [
      "-f", "hls", "-hls_time", "2", "-hls_list_size", "0", "-hls_segment_filename", join(dir, "%05d.ts"), join(dir, "index.m3u8"),
    ], dir);
    const durations = [...readFileSync(join(dir, "index.m3u8"), "utf8").matchAll(/#EXTINF:([\d.]+)/g)].map((m) => Number(m[1]));
    return readdirSync(dir).filter((f) => f.endsWith(".ts")).sort().map((f, i) => ({ duration: durations[i], data: readFileSync(join(dir, f)) }));
  });
}

// --- Watching ---

export interface Seen {
  /** When each picture was filmed (seconds into the match), and by whom. */
  pictures: { at: number; by: "phone" | "broadcast" }[];
  /** Seconds of sound, and where in it the beeps begin. */
  soundSeconds: number;
  beeps: number[];
  /** What ffmpeg complained about. */
  complaints: string;
}

/** Decode a file or playlist whole. */
export function watch(path: string): Seen {
  const run = (args: string[]) => {
    const r = spawnSync(ffmpeg, ["-v", "warning", "-nostdin", "-i", path, ...args], { maxBuffer: 2 ** 30 });
    if (r.status !== 0) throw new Error(r.stderr.toString());
    return r;
  };
  const video = run(["-map", "0:v:0", "-fps_mode", "passthrough", "-vf", `scale=${WIDTH}:${HEIGHT},crop=${BLOCKS * BLOCK}:16:0:40,scale=${BLOCKS}:1:flags=area,format=gray`, "-f", "rawvideo", "pipe:1"]);
  const pictures: Seen["pictures"] = [];
  for (let i = 0; i + BLOCKS <= video.stdout.length; i += BLOCKS) {
    let n = 0;
    for (let b = 0; b < 16; b++) if (video.stdout[i + b] > 125) n |= 1 << b;
    pictures.push({ at: n / FPS, by: video.stdout[i + 16] > 125 ? "phone" : "broadcast" });
  }
  const audio = run(["-map", "0:a:0?", "-ac", "1", "-ar", "48000", "-f", "s16le", "pipe:1"]).stdout;
  const beeps: number[] = [];
  let quiet = Infinity;
  for (let i = 0; i < audio.length / 2; i++) {
    if (Math.abs(audio.readInt16LE(i * 2)) > 9000) {
      if (quiet > 48000 * 0.3) beeps.push(i / 48000);
      quiet = 0;
    } else quiet++;
  }
  return { pictures, soundSeconds: audio.length / 2 / 48000, beeps, complaints: video.stderr.toString() };
}

/** Decode something from storage: files by name, the one to open last. */
export function watchFiles(files: [string, Buffer | string][]): Promise<Seen> {
  return inTemp(async (dir) => {
    for (const [name, data] of files) writeFileSync(join(dir, name), data);
    return watch(join(dir, files.at(-1)![0]));
  });
}

/** Decode a stored playlist with the segments it names. */
export function watchPlaylist(storage: FakeStorage, folder: string, playlist: string): Promise<Seen> {
  const names = playlist.split("\n").filter((l) => l && !l.startsWith("#"));
  return watchFiles([
    ...names.map((n): [string, Buffer] => {
      const data = storage.files.get(`${folder}/${n}`);
      if (!data) throw new Error(`${folder}/${n} saknas`);
      return [n, data];
    }),
    ["index.m3u8", playlist],
  ]);
}

// --- The phone ---

export interface PhonePart { from: number; seconds: number; ended?: string; data: Awaited<ReturnType<typeof filmPart>> }

export async function phonePart(shot: Omit<Shot, "by">, ended = "stop"): Promise<PhonePart> {
  return { from: shot.from, seconds: shot.seconds, ended, data: await filmPart(shot) };
}

/** What the phone has of a match that began at `t0` (ms, by its own clock): the manifest, and the files in it. */
export function phoneRecording(t0: number, parts: PhonePart[], more: Record<string, unknown>) {
  const files = new Map<string, Buffer>();
  const iso = (s: number) => new Date(t0 + s * 1000).toISOString();
  const last = parts.at(-1)!;
  const manifest: Record<string, unknown> & { recordingId: string } = {
    version: 1, recordingId: "0f7c8a52-3b1d-4c6e-9a70-5d2e8b4f1c33", sentAt: new Date().toISOString(), final: true, mode: "live",
    streamIds: [], cameraName: "Läktaren", team: "Hemmalaget", opponent: "Gästerna", matchDate: "2026-12-12",
    startedAt: iso(parts[0].from), endedAt: iso(last.from + last.seconds), events: [], liveQuality: "low",
    parts: parts.map((p, i) => {
      files.set(`p${i + 1}/init.mp4`, p.data.init);
      return {
        n: i + 1, startedAt: iso(p.from), quality: "high", bitrate: 5_000_000, initBytes: p.data.init.length, ended: p.ended,
        pieces: p.data.pieces.map((piece, j) => {
          files.set(`p${i + 1}/${String(j + 1).padStart(5, "0")}.m4s`, piece.data);
          return { n: j + 1, start: piece.start, duration: piece.duration, bytes: piece.data.length };
        }),
      };
    }),
    ...more,
  };
  return { manifest, files };
}
