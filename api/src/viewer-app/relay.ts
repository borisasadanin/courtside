/**
 * The live picture, handed on to the viewer app (contract section 3).
 *
 * Viewers are never given an address at Restreamer: the playlist is read here, written anew with names of our own, and
 * a segment is fetched only by a name from a playlist just read. However many
 * watch, Restreamer is asked once: a playlist is kept for a second and a
 * segment for a few, in memory only. Who may watch is checked before any of
 * this, on every request (access.ts).
 */
import crypto from "node:crypto";
import { restreamer } from "../state.js";
import { extractMediaPlaylistUrl } from "../segment-collector.js";
import type { StreamMeta } from "../state.js";

const PLAYLIST_MS = 1000;
/** Picture older than this is not live. */
export const STALE_MS = 12_000;
/** A name that has left the playlist can still be asked for by a player that is behind. */
const NAME_MS = 30_000;
const SEGMENT_MS = 12_000;
const MAX_SEGMENT_BYTES = 16 * 1024 * 1024;
const MAX_CACHE_BYTES = 64 * 1024 * 1024;

/** What is passed on of a playlist. Not ENDLIST: the broadcast ends when the club says so. */
const TAGS = /^#(EXTM3U|EXT-X-VERSION|EXT-X-TARGETDURATION|EXT-X-MEDIA-SEQUENCE|EXT-X-DISCONTINUITY-SEQUENCE|EXT-X-DISCONTINUITY|EXT-X-INDEPENDENT-SEGMENTS|EXT-X-PROGRAM-DATE-TIME|EXTINF)\b/;

interface Feed {
  part: number;
  /** New whenever the player must start over: another camera, part or run of ffmpeg. */
  revision: string;
  sequence: number;
  uris: string[];
  /** When the playlist last had something new. 0 until that has been seen: a playlist can lie there long after its camera. */
  changedAt: number;
  playlist: string | null;
  names: Map<string, { url: string; seenAt: number }>;
  mediaUrl: string | null;
  readAt: number;
  reading: Promise<void> | null;
}

export interface Picture {
  revision: string;
  /** Something new has come within STALE_MS. Null when it has only been seen once, so nothing can be said. */
  fresh: boolean | null;
  playlist: string;
}

const newRevision = () => crypto.randomBytes(9).toString("base64url");

async function get(url: string, timeoutMs: number): Promise<Response> {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`Restreamer answered ${res.status}`);
  return res;
}

export class Relay {
  private readonly feeds = new Map<string, Feed>();
  private readonly segments = new Map<string, { at: number; bytes: number; data: Promise<Buffer> }>();

  /** The stream's picture as it is now, or null when it has none. Never throws. */
  async look(streamId: string, { partNumber: part, secret }: Pick<StreamMeta, "partNumber" | "secret">): Promise<Picture | null> {
    let feed = this.feeds.get(streamId);
    if (!feed || feed.part !== part) {
      feed = { part, revision: newRevision(), sequence: -1, uris: [], changedAt: 0, playlist: null, names: new Map(), mediaUrl: null, readAt: 0, reading: null };
      this.feeds.set(streamId, feed);
    }
    if (Math.abs(Date.now() - feed.readAt) >= PLAYLIST_MS) {
      const current = feed;
      feed.reading ??= this.read(restreamer.hlsUrl(streamId, part, secret), current)
        .catch(() => { current.mediaUrl = null; })
        .finally(() => { current.readAt = Date.now(); current.reading = null; });
      await feed.reading;
    }
    if (!feed.playlist) return null;
    return { revision: feed.revision, fresh: feed.changedAt ? Date.now() - feed.changedAt < STALE_MS : null, playlist: feed.playlist };
  }

  private async read(url: string, feed: Feed): Promise<void> {
    const memfs = `${restreamer.baseUrlValue}/memfs`;
    if (!feed.mediaUrl) {
      const text = await (await get(url, 3000)).text();
      feed.mediaUrl = extractMediaPlaylistUrl(text, memfs) ?? url;
    }
    const text = await (await get(feed.mediaUrl, 3000)).text();
    if (!text.trimStart().startsWith("#EXTM3U")) throw new Error("Not a playlist");
    this.take(feed, text, memfs);
  }

  private take(feed: Feed, text: string, memfs: string): void {
    const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
    const sequence = Number(/^#EXT-X-MEDIA-SEQUENCE:(\d+)/m.exec(text)?.[1] ?? 0);
    const uris = lines.filter((l) => !l.startsWith("#"));
    if (uris.length === 0) return;

    const { uris: before } = feed;
    // Numbering that goes back, or other pictures under the same numbers: ffmpeg has started over
    const over = before.length > 0 && (sequence < feed.sequence || (sequence === feed.sequence && (uris.length < before.length || uris[0] !== before[0])));
    if (over) {
      feed.revision = newRevision();
      feed.names.clear();
    }
    if (over || before.length > 0 && (sequence !== feed.sequence || uris.at(-1) !== before.at(-1))) feed.changedAt = Date.now();
    feed.sequence = sequence;
    feed.uris = uris;

    const out: string[] = [];
    let n = sequence;
    for (const line of lines) {
      if (line.startsWith("#")) {
        if (TAGS.test(line)) out.push(line);
        continue;
      }
      const url = new URL(line, `${memfs}/`);
      const name = `${n++}.ts`;
      out.push(name);
      // A playlist can only point at Restreamer's own files
      if (url.href.startsWith(`${memfs}/`)) feed.names.set(name, { url: url.href, seenAt: Date.now() });
    }
    for (const [name, { seenAt }] of feed.names) if (Date.now() - seenAt > NAME_MS) feed.names.delete(name);
    feed.playlist = `${out.join("\n")}\n`;
  }

  /** A segment by the name the playlist gave it, or null for any other. Throws when Restreamer does not have it. */
  async segment(streamId: string, revision: string, name: string): Promise<Buffer | null> {
    const feed = this.feeds.get(streamId);
    const url = feed?.revision === revision ? feed.names.get(name)?.url : undefined;
    if (!url) return null;
    // After a restart ffmpeg uses the same names for other pictures
    const key = `${revision} ${url}`;
    this.tidy();
    const known = this.segments.get(key);
    if (known) return known.data;

    const entry = { at: Date.now(), bytes: 0, data: this.fetchSegment(url) };
    this.segments.set(key, entry);
    try {
      const data = await entry.data;
      entry.bytes = data.length;
      return data;
    } catch (err) {
      this.segments.delete(key);
      throw err;
    }
  }

  private async fetchSegment(url: string): Promise<Buffer> {
    const res = await get(url, 8000);
    if (Number(res.headers.get("content-length") ?? 0) > MAX_SEGMENT_BYTES) throw new Error("Segment too large");
    const data = Buffer.from(await res.arrayBuffer());
    if (data.length > MAX_SEGMENT_BYTES) throw new Error("Segment too large");
    return data;
  }

  private tidy(): void {
    let bytes = 0;
    // Newest first, so that the oldest go when there is too much
    for (const [key, s] of [...this.segments].reverse()) {
      bytes += s.bytes;
      if (Math.abs(Date.now() - s.at) > SEGMENT_MS || bytes > MAX_CACHE_BYTES) this.segments.delete(key);
    }
  }

  /** Forget streams that are over. */
  keep(streamIds: { has(id: string): boolean }): void {
    for (const id of this.feeds.keys()) if (!streamIds.has(id)) this.feeds.delete(id);
  }
}
