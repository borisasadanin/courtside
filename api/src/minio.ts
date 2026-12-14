import {
  S3Client,
  CreateBucketCommand,
  DeleteBucketPolicyCommand,
  GetObjectCommand,
  PutObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  DeleteObjectsCommand,
  DeleteBucketCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import type { Readable } from "node:stream";
import type { VodEntry, HighlightClip } from "./types.js";
import type { Device, DeviceInvite } from "./devices.js";
import { config } from "./config.js";

const BUCKET = config.MINIO_RECORDINGS_BUCKET;
const VOD_INDEX_KEY = "vod-index.json";
const CLIPS_INDEX_KEY = "clips-index.json";
const DEVICE_INDEX_KEY = "devices.json";
const INVITE_INDEX_KEY = "device-invites.json";
const STREAM_META_KEY = "active-streams.json";

/** Folders that hold everyone's, and how much of a path names one thing in them. */
const SHARED_FOLDERS: Record<string, number> = { config: 3, clips: 2, guest: 2, uploads: 2, sponsors: 2 };

/**
 * Throws unless this prefix names one thing: a recording, a clip, an upload. An
 * id that is empty, or that is the name of one of the platform's own folders,
 * would otherwise delete every match, clip or setting there is. Whoever builds
 * the prefix checks the id; this is for the day one of them does not.
 */
export function assertOneThing(prefix: string): void {
  const parts = prefix.split("/");
  const last = parts.pop()!;
  // "<folder>/" or "<folder>/<id>.", never half a name: "clips/ab" is also "clips/abc/"
  const whole = last === "" || /^[^.].*\.$/.test(last);
  const named = [...parts, ...(last ? [last] : [])];
  const odd = parts.length === 0 || named.some((part) => part === "" || /^\.+$/.test(part));
  if (!whole || odd || named.length < (Object.hasOwn(SHARED_FOLDERS, named[0]) ? SHARED_FOLDERS[named[0]] : 1)) {
    throw new Error(`Refusing to delete everything under "${prefix}"`);
  }
}

export class MinioClient {
  private s3: S3Client;
  private endpoint: string;

  /** Async mutex to prevent concurrent read-modify-write on vod-index.json */
  private writeLock: Promise<void> = Promise.resolve();

  private async withLock<T>(fn: () => Promise<T>): Promise<T> {
    let release: () => void;
    const acquired = new Promise<void>((r) => { release = r; });
    const prev = this.writeLock;
    this.writeLock = acquired;
    await prev;
    try {
      return await fn();
    } finally {
      release!();
    }
  }

  constructor(endpoint: string, accessKey: string, secretKey: string) {
    this.endpoint = endpoint.replace(/\/$/, "");
    this.s3 = new S3Client({
      endpoint: this.endpoint,
      region: "us-east-1",
      credentials: {
        accessKeyId: accessKey,
        secretAccessKey: secretKey,
      },
      forcePathStyle: true, // Required for MinIO
    });
  }

  /**
   * Ensure the recordings bucket exists and is NOT publicly readable.
   *
   * Earlier versions attached a public-read policy so browsers could fetch HLS
   * segments directly.  That made every recording readable by anyone who knew
   * or guessed a URL, regardless of the viewer PIN — the PIN guarded the API,
   * not the media.  Segments are now reached through short-lived presigned
   * URLs issued by the media routes, so the policy is actively removed rather
   * than merely not set: an installation that was public before becomes
   * private on the next start.
   */
  async ensureBucket(): Promise<void> {
    try {
      await this.s3.send(new HeadBucketCommand({ Bucket: BUCKET }));
    } catch {
      await this.s3.send(new CreateBucketCommand({ Bucket: BUCKET }));
    }

    try {
      await this.s3.send(new DeleteBucketPolicyCommand({ Bucket: BUCKET }));
    } catch {
      // No policy to remove — already private.
    }
  }

  /** Read-only existence check. Preflight uses it, because a check must not change what it measures. */
  async bucketExists(): Promise<boolean> {
    try {
      await this.s3.send(new HeadBucketCommand({ Bucket: BUCKET }));
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Short-lived presigned GET URL for one object.
   *
   * Expiry is deliberately short: the media routes presign at request time and
   * redirect, so a URL only has to survive the fetch that follows it.  A leaked
   * URL is then useless within minutes.
   */
  async presignGet(key: string, expiresInSeconds = 300): Promise<string> {
    return getSignedUrl(
      this.s3,
      new GetObjectCommand({ Bucket: BUCKET, Key: key }),
      { expiresIn: expiresInSeconds }
    );
  }

  /**
   * Presigned PUT URL, so the browser can upload a file straight to storage.
   * The API is behind a proxy that refuses request bodies over 64 MiB, which
   * a sponsor film easily is. The browser must send exactly this Content-Type
   * and no x-amz-* headers: storage's CORS allows Content-Type only.
   */
  async presignPut(key: string, contentType: string, expiresInSeconds = 3600): Promise<string> {
    return getSignedUrl(
      this.s3,
      new PutObjectCommand({ Bucket: BUCKET, Key: key, ContentType: contentType }),
      { expiresIn: expiresInSeconds }
    );
  }

  /**
   * Stream an object to a local file, without holding it in memory. For files
   * a child process must read: ffmpeg from ffmpeg-static on Linux cannot look
   * up a host name (statically linked glibc), so it cannot fetch from storage
   * itself (#117).
   */
  async downloadToFile(key: string, path: string): Promise<void> {
    const res = await this.s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
    if (!res.Body) throw new Error(`Tomt svar för ${key}`);
    await pipeline(res.Body as Readable, createWriteStream(path));
  }

  /** Size of an object in bytes, or null when there is none. */
  async objectSize(key: string): Promise<number | null> {
    try {
      const res = await this.s3.send(new HeadObjectCommand({ Bucket: BUCKET, Key: key }));
      return res.ContentLength ?? 0;
    } catch (err) {
      const e = err as { name?: string; $metadata?: { httpStatusCode?: number } };
      if (e.name === "NotFound" || e.name === "NoSuchKey" || e.$metadata?.httpStatusCode === 404) return null;
      throw err;
    }
  }

  /** True when the object exists. Used to reject media requests for unknown keys. */
  async objectExists(key: string): Promise<boolean> {
    try {
      await this.s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Read one of the JSON indexes. Only a missing file counts as empty: any
   * other failure (storage still starting, a network error, a half-read file)
   * throws. Every index is changed by read, modify, write, so an error taken
   * for "empty" would write the empty list back over every recording.
   */
  private async readIndex<T>(key: string, empty: T): Promise<T> {
    try {
      const res = await this.s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
      const body = await res.Body?.transformToString();
      return body ? (JSON.parse(body) as T) : empty;
    } catch (err) {
      const name = (err as { name?: string }).name;
      if (name === "NoSuchKey" || name === "NotFound") return empty;
      throw err;
    }
  }

  /** Read the VOD index from MinIO. Returns [] if not found. */
  async readVodIndex(): Promise<VodEntry[]> {
    return this.readIndex<VodEntry[]>(VOD_INDEX_KEY, []);
  }

  /** Write the VOD index to MinIO. */
  async writeVodIndex(entries: VodEntry[]): Promise<void> {
    await this.s3.send(
      new PutObjectCommand({
        Bucket: BUCKET,
        Key: VOD_INDEX_KEY,
        Body: JSON.stringify(entries, null, 2),
        ContentType: "application/json",
      })
    );
  }

  /** Add a new VOD entry and persist (mutex-protected). */
  async addVodEntry(entry: VodEntry): Promise<void> {
    return this.withLock(async () => {
      const entries = await this.readVodIndex();
      entries.push(entry);
      await this.writeVodIndex(entries);
    });
  }

  /**
   * Update an existing VOD entry (by id) and persist (mutex-protected).
   * Returns false when there is no such entry. A field set to undefined is removed.
   */
  async updateVodEntry(
    id: string,
    update: Partial<VodEntry>
  ): Promise<boolean> {
    return this.withLock(async () => {
      const entries = await this.readVodIndex();
      const idx = entries.findIndex((e) => e.id === id);
      if (idx === -1) return false;
      entries[idx] = { ...entries[idx], ...update };
      await this.writeVodIndex(entries);
      return true;
    });
  }

  /** Remove a VOD entry by id and persist (mutex-protected). */
  async removeVodEntry(id: string): Promise<boolean> {
    return this.withLock(async () => {
      const entries = await this.readVodIndex();
      const filtered = entries.filter((e) => e.id !== id);
      if (filtered.length === entries.length) return false;
      await this.writeVodIndex(filtered);
      return true;
    });
  }

  // ============================
  // Clips index (persistent, like VOD index)
  // ============================

  /** Read the clips index from MinIO. Returns [] if not found. */
  async readClipsIndex(): Promise<HighlightClip[]> {
    return this.readIndex<HighlightClip[]>(CLIPS_INDEX_KEY, []);
  }

  /** Write the clips index to MinIO. */
  async writeClipsIndex(entries: HighlightClip[]): Promise<void> {
    await this.s3.send(
      new PutObjectCommand({
        Bucket: BUCKET,
        Key: CLIPS_INDEX_KEY,
        Body: JSON.stringify(entries, null, 2),
        ContentType: "application/json",
      })
    );
  }

  /** Add a new clip entry and persist (mutex-protected). */
  async addClipEntry(entry: HighlightClip): Promise<void> {
    return this.withLock(async () => {
      const entries = await this.readClipsIndex();
      entries.push(entry);
      await this.writeClipsIndex(entries);
    });
  }

  /** Remove the clips that match and persist (mutex-protected). Returns those removed. */
  async removeClipEntries(match: (clip: HighlightClip) => boolean): Promise<HighlightClip[]> {
    return this.withLock(async () => {
      const entries = await this.readClipsIndex();
      const removed = entries.filter(match);
      if (removed.length > 0) await this.writeClipsIndex(entries.filter((c) => !match(c)));
      return removed;
    });
  }

  /**
   * Change one clip and persist (mutex-protected). Returns false when there is
   * no such clip, so one deleted meanwhile is never brought back (#290).
   */
  async updateClipEntry(id: string, update: Partial<HighlightClip>): Promise<boolean> {
    return this.withLock(async () => {
      const entries = await this.readClipsIndex();
      const idx = entries.findIndex((c) => c.id === id);
      if (idx === -1) return false;
      entries[idx] = { ...entries[idx], ...update };
      await this.writeClipsIndex(entries);
      return true;
    });
  }

  // ============================
  // Live stream metadata
  // ============================

  /**
   * Metadata for streams that have not finished.
   *
   * Kept in storage because it is the only record of how a recording is put
   * together — which parts exist and in what order. The segments survive a
   * restart on their own; without this, nothing knows how to stitch them.
   */
  async readStreamMetaIndex(): Promise<Record<string, unknown>> {
    return this.readIndex<Record<string, unknown>>(STREAM_META_KEY, {});
  }

  async writeStreamMetaIndex(index: Record<string, unknown>): Promise<void> {
    return this.withLock(async () => {
      await this.s3.send(
        new PutObjectCommand({
          Bucket: BUCKET,
          Key: STREAM_META_KEY,
          Body: JSON.stringify(index, null, 2),
          ContentType: "application/json",
        })
      );
    });
  }

  // ============================
  // Device registry
  // ============================

  /** Read the paired-camera registry. Returns [] when nothing is paired yet. */
  async readDeviceIndex(): Promise<Device[]> {
    return this.readIndex<Device[]>(DEVICE_INDEX_KEY, []);
  }

  /** Persist the paired-camera registry (mutex-protected, like the other indexes). */
  async writeDeviceIndex(devices: Device[]): Promise<void> {
    return this.withLock(async () => {
      await this.s3.send(
        new PutObjectCommand({
          Bucket: BUCKET,
          Key: DEVICE_INDEX_KEY,
          Body: JSON.stringify(devices, null, 2),
          ContentType: "application/json",
        })
      );
    });
  }

  /** Read the camera invites. Returns [] when none has been made. */
  async readInviteIndex(): Promise<DeviceInvite[]> {
    return this.readIndex<DeviceInvite[]>(INVITE_INDEX_KEY, []);
  }

  /** Persist the camera invites (mutex-protected, like the other indexes). */
  async writeInviteIndex(invites: DeviceInvite[]): Promise<void> {
    return this.withLock(async () => {
      await this.s3.send(
        new PutObjectCommand({
          Bucket: BUCKET,
          Key: INVITE_INDEX_KEY,
          Body: JSON.stringify(invites, null, 2),
          ContentType: "application/json",
        })
      );
    });
  }

  /** Storage key of the stitched VOD playlist for a recording. */
  vodPlaylistKey(streamId: string): string {
    return `${streamId}/index.m3u8`;
  }

  /** Storage key of a highlight clip's manifest. */
  clipManifestKey(streamId: string, clipId: string): string {
    return `clips/${streamId}/${clipId}.m3u8`;
  }

  /** Storage key of a highlight clip's MP4. */
  clipMp4Key(streamId: string, clipId: string): string {
    return `clips/${streamId}/${clipId}.mp4`;
  }

  /** Storage key of a highlight clip's thumbnail. */
  clipThumbnailKey(streamId: string, clipId: string): string {
    return `clips/${streamId}/${clipId}.jpg`;
  }

  /** Get total size of all objects under a prefix (streamId/) in bytes */
  async getVodSize(streamId: string): Promise<number> {
    let totalSize = 0;
    let continuationToken: string | undefined;

    do {
      const res = await this.s3.send(
        new ListObjectsV2Command({
          Bucket: BUCKET,
          Prefix: `${streamId}/`,
          ContinuationToken: continuationToken,
        })
      );
      for (const obj of res.Contents || []) {
        totalSize += obj.Size || 0;
      }
      continuationToken = res.NextContinuationToken;
    } while (continuationToken);

    return totalSize;
  }

  /** Get storage info: total used bytes and per-VOD sizes */
  async getStorageInfo(
    vodEntries: VodEntry[]
  ): Promise<{ totalBytes: number; vods: { id: string; sizeBytes: number }[] }> {
    const vods: { id: string; sizeBytes: number }[] = [];
    let totalBytes = 0;

    await Promise.all(
      vodEntries.map(async (entry) => {
        const size = await this.getVodSize(entry.id);
        vods.push({ id: entry.id, sizeBytes: size });
        totalBytes += size;
      })
    );

    return { totalBytes, vods };
  }

  /** Upload a raw buffer to a key in the recordings bucket */
  async uploadBuffer(key: string, body: Buffer | string, contentType: string): Promise<void> {
    await this.s3.send(
      new PutObjectCommand({
        Bucket: BUCKET,
        Key: key,
        Body: body,
        ContentType: contentType,
      })
    );
  }

  /** Download a file from the recordings bucket as a Buffer */
  async downloadBuffer(key: string): Promise<Buffer> {
    const res = await this.s3.send(
      new GetObjectCommand({ Bucket: BUCKET, Key: key })
    );
    const bytes = await res.Body?.transformToByteArray();
    if (!bytes) throw new Error(`Empty response for key: ${key}`);
    return Buffer.from(bytes);
  }

  /** Read a text file from the recordings bucket. Returns null if not found. */
  async readFile(key: string): Promise<string | null> {
    try {
      const res = await this.s3.send(
        new GetObjectCommand({ Bucket: BUCKET, Key: key })
      );
      return (await res.Body?.transformToString()) ?? null;
    } catch {
      return null;
    }
  }

  /**
   * Read a text file, telling "not there" (null) apart from "could not ask"
   * (throws).  readFile() treats both as null, which is fine for indexes but
   * not for state where a storage hiccup must not look like a fresh start.
   */
  async readFileIfExists(key: string): Promise<string | null> {
    try {
      const res = await this.s3.send(
        new GetObjectCommand({ Bucket: BUCKET, Key: key })
      );
      return (await res.Body?.transformToString()) ?? null;
    } catch (err) {
      const name = (err as { name?: string }).name;
      if (name === "NoSuchKey" || name === "NotFound") return null;
      throw err;
    }
  }

  /** Delete one object. Used by preflight to clean up its probe. */
  async deleteObject(key: string): Promise<void> {
    await this.s3.send(
      new DeleteObjectsCommand({
        Bucket: BUCKET,
        Delete: { Objects: [{ Key: key }], Quiet: true },
      })
    );
  }

  /**
   * Deletes every object in the bucket, then the bucket.  Used when the whole
   * installation is removed: recordings, clips, settings, codes and logo all
   * live here.  Returns how many objects were deleted.
   */
  async deleteEverything(): Promise<number> {
    let deleted = 0;
    for (;;) {
      const listRes = await this.s3.send(new ListObjectsV2Command({ Bucket: BUCKET }));
      const objects = listRes.Contents || [];
      if (objects.length === 0) break;
      await this.s3.send(
        new DeleteObjectsCommand({
          Bucket: BUCKET,
          Delete: { Objects: objects.map((o) => ({ Key: o.Key })), Quiet: true },
        })
      );
      deleted += objects.length;
    }
    await this.s3.send(new DeleteBucketCommand({ Bucket: BUCKET }));
    return deleted;
  }

  /** Delete all objects under a prefix (streamId/) */
  async deleteVodFiles(streamId: string): Promise<number> {
    return this.deletePrefix(`${streamId}/`);
  }

  /** Every key that starts with prefix. */
  async listKeys(prefix: string): Promise<string[]> {
    const keys: string[] = [];
    let continuationToken: string | undefined;
    do {
      const listRes = await this.s3.send(
        new ListObjectsV2Command({ Bucket: BUCKET, Prefix: prefix, ContinuationToken: continuationToken })
      );
      for (const o of listRes.Contents || []) if (o.Key) keys.push(o.Key);
      continuationToken = listRes.NextContinuationToken;
    } while (continuationToken);
    return keys;
  }

  /** Every object whose key starts with prefix, with its size in bytes. */
  async listSizes(prefix: string): Promise<Map<string, number>> {
    const sizes = new Map<string, number>();
    let continuationToken: string | undefined;
    do {
      const res = await this.s3.send(
        new ListObjectsV2Command({ Bucket: BUCKET, Prefix: prefix, ContinuationToken: continuationToken })
      );
      for (const o of res.Contents || []) if (o.Key) sizes.set(o.Key, o.Size ?? 0);
      continuationToken = res.NextContinuationToken;
    } while (continuationToken);
    return sizes;
  }

  /** Delete these objects, a thousand at a time as S3 allows. */
  async deleteKeys(keys: string[]): Promise<void> {
    for (let i = 0; i < keys.length; i += 1000) {
      await this.s3.send(
        new DeleteObjectsCommand({
          Bucket: BUCKET,
          Delete: { Objects: keys.slice(i, i + 1000).map((Key) => ({ Key })), Quiet: true },
        })
      );
    }
  }

  /** Delete every object whose key starts with prefix. Returns how many. */
  async deletePrefix(prefix: string): Promise<number> {
    assertOneThing(prefix);
    let deleted = 0;
    let continuationToken: string | undefined;

    do {
      const listRes = await this.s3.send(
        new ListObjectsV2Command({
          Bucket: BUCKET,
          Prefix: prefix,
          ContinuationToken: continuationToken,
        })
      );

      const objects = listRes.Contents || [];
      if (objects.length === 0) break;

      await this.s3.send(
        new DeleteObjectsCommand({
          Bucket: BUCKET,
          Delete: {
            Objects: objects.map((o) => ({ Key: o.Key })),
            Quiet: true,
          },
        })
      );

      deleted += objects.length;
      continuationToken = listRes.NextContinuationToken;
    } while (continuationToken);

    return deleted;
  }
}
