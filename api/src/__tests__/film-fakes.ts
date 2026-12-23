/**
 * A whole platform with storage, Restreamer and the camera's picture faked, so
 * tests can film a match through the real routes (#261–#267). Only the clock
 * is faked (`Date`), not the timers: a match is filmed two seconds at a time.
 */
import { inputName, outputName, type SecretNames } from "../viewer-app/secret-names.js";
import { vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { collectors, clipsByStream, initServices, matches, streamMeta } from "../state.js";
import { finished } from "../films.js";
import { resetStreamMetaRestore } from "../stream-meta-store.js";
import streamRoutes from "../routes/streams.js";
import vodRoutes from "../routes/vod.js";
import clipRoutes from "../routes/clip-routes.js";
import adminRoutes from "../routes/admin.js";
import matchRoutes from "../routes/match-routes.js";
import guestAdminRoutes from "../routes/guest-admin-routes.js";
import broadcastRoutes from "../routes/broadcast-routes.js";
import deviceRoutes from "../routes/device-routes.js";
import recordingRoutes from "../routes/recording-routes.js";
import { config } from "../config.js";
import type { HighlightClip, VodEntry } from "../types.js";

export const ADMIN = { "x-api-key": config.API_KEY };
export const BASE = "http://restreamer.invalid";

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

export function memoryStorage() {
  const files = new Map<string, string>();
  const lists: Record<string, unknown[]> = { vods: [], clips: [], devices: [], invites: [] };
  let meta: Record<string, unknown> = {};
  return {
    files,
    get vods() { return lists.vods as VodEntry[]; },
    set vods(v: VodEntry[]) { lists.vods = v; },
    get clips() { return lists.clips as HighlightClip[]; },
    vod(id: string) { return (lists.vods as VodEntry[]).find((v) => v.id === id)!; },
    /** Every file or index row that has to do with these recordings. */
    traces(ids: string[]) {
      return [
        ...[...files.keys()].filter((k) => ids.some((id) => k.startsWith(`${id}/`) || k.startsWith(`clips/${id}/`))),
        ...(lists.vods as VodEntry[]).filter((v) => ids.includes(v.id)).map((v) => `vod ${v.id}`),
        ...(lists.clips as HighlightClip[]).filter((c) => ids.includes(c.streamId)).map((c) => `clip ${c.id}`),
      ];
    },
    readVodIndex: async () => copy(lists.vods as VodEntry[]),
    addVodEntry: async (e: VodEntry) => { lists.vods.push(copy(e)); },
    updateVodEntry: async (id: string, update: Partial<VodEntry>) => {
      const i = (lists.vods as VodEntry[]).findIndex((v) => v.id === id);
      if (i === -1) return false;
      lists.vods[i] = copy({ ...(lists.vods[i] as VodEntry), ...update });
      return true;
    },
    removeVodEntry: async (id: string) => {
      const before = lists.vods.length;
      lists.vods = (lists.vods as VodEntry[]).filter((v) => v.id !== id);
      return lists.vods.length < before;
    },
    readClipsIndex: async () => copy(lists.clips as HighlightClip[]),
    addClipEntry: async (c: HighlightClip) => { lists.clips.push(copy(c)); },
    removeClipEntries: async (match: (c: HighlightClip) => boolean) => {
      const gone = (lists.clips as HighlightClip[]).filter(match);
      lists.clips = (lists.clips as HighlightClip[]).filter((c) => !match(c));
      return gone;
    },
    readDeviceIndex: async () => copy(lists.devices),
    writeDeviceIndex: async (d: unknown[]) => { lists.devices = copy(d); },
    readInviteIndex: async () => copy(lists.invites),
    writeInviteIndex: async (d: unknown[]) => { lists.invites = copy(d); },
    readStreamMetaIndex: async () => copy(meta),
    writeStreamMetaIndex: async (m: Record<string, unknown>) => { meta = copy(m); },
    readFile: async (key: string) => files.get(key) ?? null,
    readFileIfExists: async (key: string) => files.get(key) ?? null,
    listKeys: async (prefix: string) => [...files.keys()].filter((key) => key.startsWith(prefix)),
    uploadBuffer: async (key: string, body: Buffer | string) => { files.set(key, body.toString()); },
    downloadBuffer: async (key: string) => {
      if (!files.has(key)) throw new Error(`NoSuchKey ${key}`);
      return Buffer.from(files.get(key)!);
    },
    deleteObject: async (key: string) => { files.delete(key); },
    deletePrefix: async (prefix: string) => {
      const keys = [...files.keys()].filter((k) => k.startsWith(prefix));
      for (const k of keys) files.delete(k);
      return keys.length;
    },
    async deleteVodFiles(id: string): Promise<number> { return this.deletePrefix(`${id}/`); },
    presignGet: async (key: string) => `https://storage.example.com/${key}`,
    getStorageInfo: async (vods: VodEntry[]) => ({
      totalBytes: vods.length * 100,
      vods: vods.map((v) => ({ id: v.id, sizeBytes: 100 })),
    }),
    vodPlaylistKey: (id: string) => `${id}/index.m3u8`,
    clipManifestKey: (id: string, clip: string) => `clips/${id}/${clip}.m3u8`,
    clipMp4Key: (id: string, clip: string) => `clips/${id}/${clip}.mp4`,
    clipThumbnailKey: (id: string, clip: string) => `clips/${id}/${clip}.jpg`,
  };
}

/** What Restreamer's memfs holds per feed: ffmpeg's numbering since it last started. */
interface Feed { from: number; names: string[] }

export class Platform {
  storage = memoryStorage();
  app!: FastifyInstance;
  /** Streams counted as active and as paused, like the instance manager does. */
  count = { active: 0, paused: 0 };
  processes = new Set<string>();
  protected feeds = new Map<string, Feed>();

  async start(at = "2026-12-12T12:00:00.000Z"): Promise<void> {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(at));
    streamMeta.clear();
    collectors.clear();
    clipsByStream.clear();
    resetStreamMetaRestore();
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => this.serve(String(url), init)));

    const restreamer = {
      rtmpHost: "rtmp.example.com",
      baseUrlValue: BASE,
      createProcess: vi.fn(async (id: string) => { this.processes.add(id); }),
      deleteProcess: vi.fn(async (id: string) => { this.processes.delete(id); }),
      switchPart: vi.fn(async () => "switched"),
      listManagedProcesses: vi.fn(async () =>
        [...this.processes].map((id) => ({ config: { id: `${config.PROCESS_PREFIX}${id}` }, state: { exec: "running" } }))),
      isHlsLive: vi.fn(async () => true),
      rtmpUrl: (id: string, secret?: SecretNames) => `rtmp://rtmp.example.com/live/${inputName(id, secret)}`,
      hlsUrl: (id: string, part = 1, secret?: SecretNames) => `${BASE}/memfs/${outputName(id, part, secret)}.m3u8`,
    };
    const osc = {
      getState: () => "running",
      isUp: () => true,
      getInfo: () => ({ url: BASE, rtmpHost: "rtmp.example.com" }),
      ensureRunning: vi.fn(),
      syncActiveCount: vi.fn(),
      streamStarted: () => { this.count.active++; },
      streamEnded: () => { this.count.active--; },
      streamPaused: () => { this.count.active--; this.count.paused++; },
      streamResumed: () => { this.count.active++; this.count.paused--; },
      pausedStreamEnded: () => { this.count.paused--; },
    };
    initServices(restreamer as never, this.storage as never, osc as never);

    this.app = Fastify({ logger: false });
    for (const routes of [streamRoutes, vodRoutes, adminRoutes, matchRoutes, guestAdminRoutes, broadcastRoutes, deviceRoutes, recordingRoutes]) {
      await this.app.register(routes);
    }
    await this.app.register(clipRoutes);
    await this.addRoutes();
    await this.app.ready();
  }

  /** For a test that needs more of the platform. */
  protected async addRoutes(): Promise<void> {}

  async stop(): Promise<void> {
    await this.settle();
    for (const c of collectors.values()) await c.stop().catch(() => {});
    collectors.clear();
    streamMeta.clear();
    await this.app.close();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }

  /** A segment as Restreamer has it. */
  protected picture(file: string): BodyInit {
    return `picture ${file}`;
  }

  protected serve(url: string, _init?: RequestInit): Response {
    const file = url.replace(`${BASE}/memfs/`, "");
    if (file.endsWith(".ts")) return new Response(this.picture(file));
    const feed = this.feeds.get(file.replace(".m3u8", ""));
    if (!feed) return new Response("", { status: 404 });
    const first = Math.max(0, feed.names.length - 6);
    return new Response([
      "#EXTM3U", "#EXT-X-TARGETDURATION:2", `#EXT-X-MEDIA-SEQUENCE:${feed.from + first}`,
      ...feed.names.slice(first).flatMap((n) => ["#EXTINF:2.000000,", n]),
    ].join("\n"));
  }

  // --- Time and picture ---

  get now(): number { return Date.now(); }
  iso(offsetMs = 0): string { return new Date(Date.now() + offsetMs).toISOString(); }

  /** Time goes by without picture. */
  wait(seconds: number): void {
    vi.setSystemTime(Date.now() + seconds * 1000);
  }

  /** The camera sends for so long. `restart`: it connected again, so ffmpeg numbers from 0. */
  async film(id: string, seconds: number, { restart = false } = {}): Promise<void> {
    const part = streamMeta.get(id)!.partNumber;
    const name = part > 1 ? `${id}_p${part}` : id;
    if (restart || !this.feeds.has(name)) this.feeds.set(name, { from: 0, names: [] });
    const feed = this.feeds.get(name)!;
    for (let s = 0; s < seconds; s += 2) {
      this.wait(2);
      // The same names in every recording, which is what a film must cope with
      feed.names.push(`seg_${String(feed.names.length).padStart(5, "0")}.ts`);
      await collectors.get(id)!.pollOnce();
    }
  }

  /** Let what runs in the background finish. */
  async settle(): Promise<void> {
    for (let i = 0; i < 5; i++) {
      await new Promise((resolve) => setTimeout(resolve, 5));
      await finished(this.storage.vods.map((v) => v.id));
    }
  }

  // --- The camera ---

  async call(method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: object, headers: Record<string, string> = ADMIN) {
    const res = await this.app.inject({ method, url, headers, ...(payload && { payload }) });
    return { status: res.statusCode, body: res.body && res.headers["content-type"]?.toString().includes("json") ? res.json() : res.body };
  }

  async open(body: object, headers?: Record<string, string>) {
    const res = await this.call("POST", "/api/streams", body, headers);
    await this.settle();
    return res;
  }

  pause(id: string, body: object = { type: "period" }) { return this.call("PATCH", `/api/streams/${id}/pause`, body); }
  resume(id: string, body: object = {}) { return this.call("PATCH", `/api/streams/${id}/resume`, body); }
  async end(id: string): Promise<void> {
    await this.call("DELETE", `/api/streams/${id}`);
    await this.settle();
  }

  /** A match in the schedule between Hemmalaget and a guest team. */
  async match(opponentName = "Gästerna"): Promise<string> {
    const res = await matches.create({ date: "2026-12-12", ownTeamName: "Hemmalaget", opponentName });
    return res.id;
  }
}

/** The segments of a playlist, and where it has a discontinuity (by the index of the segment after it). */
export function readPlaylist(text: string): { uris: string[]; breaks: number[]; seconds: number; doubled: boolean } {
  const uris: string[] = [];
  const breaks: number[] = [];
  let seconds = 0;
  for (const line of text.split("\n")) {
    if (line === "#EXT-X-DISCONTINUITY") breaks.push(uris.length);
    else if (line.startsWith("#EXTINF:")) seconds += parseFloat(line.slice(8));
    else if (line && !line.startsWith("#")) uris.push(line);
  }
  return { uris, breaks, seconds, doubled: new Set(breaks).size < breaks.length };
}
