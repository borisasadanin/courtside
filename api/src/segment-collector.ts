/**
 * Segment Collector — polls Restreamer's live HLS manifest, downloads new
 * .ts segments, and uploads them to MinIO.  Builds a VOD part-manifest on
 * stop/pause so the existing playlist-stitcher can produce index.m3u8.
 */
import { SILENT_AFTER_S } from "../../web/modules/scoreboard-rules.js";
import type { MinioClient } from "./minio.js";
import type { FastifyBaseLogger } from "fastify";
import { PartScoreboard, type SegmentScoreboard } from "./scoreboard.js";

interface ParsedSegment {
  filename: string;
  duration: number;
}

interface SegmentInfo extends ParsedSegment {
  /** Wall-clock timestamp when this segment was saved to MinIO */
  savedAt: number;
}

/** Parse #EXTINF + segment filename pairs from an HLS media playlist. */
export function parseSegments(manifest: string): ParsedSegment[] {
  const lines = manifest.split("\n");
  const segments: ParsedSegment[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line.startsWith("#EXTINF:")) {
      const duration = parseFloat(line.slice(8)) || 2.0;
      // Next non-empty, non-comment line is the segment URI
      for (let j = i + 1; j < lines.length; j++) {
        const next = lines[j].trim();
        if (next && !next.startsWith("#")) {
          // Strip query params (e.g. ?session=xxx) — keep only the filename
          const filename = next.split("?")[0];
          segments.push({ filename, duration });
          i = j;
          break;
        }
      }
    }
  }
  return segments;
}

/** The playlist's EXT-X-MEDIA-SEQUENCE, or null when it has none. */
export function parseMediaSequence(manifest: string): number | null {
  const m = manifest.match(/^#EXT-X-MEDIA-SEQUENCE:(\d+)/m);
  return m ? Number(m[1]) : null;
}

/** Name a segment from a restarted feed is stored under, so it cannot clash. */
function nameInRun(filename: string, run: number): string {
  return run > 0 ? `r${run}_${filename}` : filename;
}

/** The highest restart run among stored names (see nameInRun). */
function runOf(filename: string): number {
  const m = filename.match(/^r(\d+)_/);
  return m ? Number(m[1]) : 0;
}

/**
 * Restreamer serves a master playlist that redirects to a media playlist
 * via #EXT-X-STREAM-INF. Detect this and return the media playlist URL.
 * Returns null if the manifest is already a media playlist.
 */
export function extractMediaPlaylistUrl(manifest: string, baseUrl: string): string | null {
  const lines = manifest.split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim().startsWith("#EXT-X-STREAM-INF")) {
      // Next non-empty line is the variant URI
      for (let j = i + 1; j < lines.length; j++) {
        const uri = lines[j].trim();
        if (uri && !uri.startsWith("#")) {
          // URI may be relative (e.g. "dc21e849.m3u8?session=xxx")
          return `${baseUrl}/${uri}`;
        }
      }
    }
  }
  return null;
}

export class SegmentCollector {
  private streamId: string;
  /** Resolved on each use: the instance address can become known after the collector starts. */
  private restreamerBaseUrl: () => string;
  private minio: MinioClient;
  private logger: FastifyBaseLogger;
  private partNumber: number;

  private savedSegments = new Set<string>();
  private segmentOrder: SegmentInfo[] = [];
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private readonly pollIntervalMs = 2000;
  /** Resolved media playlist URL (discovered from master playlist on first poll) */
  private mediaPlaylistUrl: string | null = null;
  /** Segments saved since the timeline was last written to storage. */
  private dirty = false;
  /**
   * How many times the feed has started over within this part. When the
   * camera drops and comes back, Restreamer restarts ffmpeg, which numbers
   * its segments from 0 again: the same names as segments already saved.
   * Each restart gets its own prefix so nothing is skipped or overwritten.
   */
  private run = 0;
  /** The media sequence of the last playlist read, to notice a restart. */
  private lastMediaSequence: number | null = null;
  /** The hall's scoreboard, when the camera sends it in the picture. */
  private scoreboard: PartScoreboard;

  constructor(
    streamId: string,
    restreamerBaseUrl: string | (() => string),
    minio: MinioClient,
    logger: FastifyBaseLogger,
    partNumber = 1,
    /**
     * Timeline recovered from storage after a restart.
     *
     * The segments themselves survive a restart because they are already in
     * object storage — it is the order and durations that live in memory, and
     * without them the recording cannot be stitched. Seeding also stops the
     * collector re-uploading segments it already has.
     */
    recovered: SegmentInfo[] = [],
  ) {
    for (const seg of recovered) {
      this.savedSegments.add(seg.filename);
      this.segmentOrder.push(seg);
      this.run = Math.max(this.run, runOf(seg.filename));
    }
    this.streamId = streamId;
    this.restreamerBaseUrl =
      typeof restreamerBaseUrl === "function" ? restreamerBaseUrl : () => restreamerBaseUrl;
    this.minio = minio;
    this.logger = logger;
    this.partNumber = partNumber;
    this.scoreboard = new PartScoreboard(minio, streamId, partNumber, recovered.length > 0);
    if (recovered.length > 0) {
      logger.info(
        `SegmentCollector recovered ${recovered.length} segments for ${streamId} part ${partNumber}`,
      );
    }
  }

  private get manifestUrl(): string {
    const memfsName = this.partNumber > 1 ? `${this.streamId}_p${this.partNumber}` : this.streamId;
    return `${this.restreamerBaseUrl()}/memfs/${memfsName}.m3u8`;
  }

  private get segmentBaseUrl(): string {
    return `${this.restreamerBaseUrl()}/memfs/`;
  }

  /** Storage key of this part's timeline checkpoint. */
  private timelineKey(): string {
    return `${this.streamId}/p${this.partNumber}.timeline.json`;
  }

  /**
   * Write the timeline to storage so a restart can pick it up.
   *
   * Called after each polling cycle that saved something, which is at most once
   * every two seconds and costs a few kilobytes — cheap next to losing a match.
   */
  private async checkpoint(): Promise<void> {
    if (!this.dirty) return;
    this.dirty = false;
    try {
      await this.minio.uploadBuffer(
        this.timelineKey(),
        JSON.stringify(this.segmentOrder),
        "application/json",
      );
    } catch (err) {
      // A missed checkpoint costs accuracy after a crash, not the recording.
      this.logger.warn(err, `Could not checkpoint timeline for ${this.streamId}`);
      this.dirty = true;
    }
  }

  /** Read back a checkpointed timeline, for recovery at startup. */
  static async readCheckpoint(
    minio: MinioClient,
    streamId: string,
    partNumber: number,
  ): Promise<SegmentInfo[]> {
    const key = `${streamId}/p${partNumber}.timeline.json`;
    // A failed read is not an empty part. Starting from zero would allow
    // a replacement receiver to overwrite the only copy of old segments.
    const raw = await minio.readFileIfExists(key);
    if (raw === null) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed) || !parsed.every((s) =>
      s && typeof s.filename === "string" && s.filename.length > 0 &&
      Number.isFinite(s.duration) && s.duration > 0 && Number.isFinite(s.savedAt)
    )) throw new Error(`Invalid segment timeline: ${key}`);
    return parsed;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.logger.info(`SegmentCollector started for ${this.streamId} part ${this.partNumber}`);
    this.pollTimer = setInterval(() => this.pollOnce(), this.pollIntervalMs);
    void this.saveScoreboard();
  }

  async stop(): Promise<string | null> {
    this.stopTimer();
    await this.pollOnce(); // final poll
    await this.saveScoreboard({ now: true });
    return this.buildAndUploadManifest();
  }

  async pause(): Promise<string | null> {
    this.stopTimer();
    await this.pollOnce(); // final poll
    await this.saveScoreboard({ now: true });
    return this.buildAndUploadManifest();
  }

  /** A replacement receiver starts from zero, even if the old playlist was
   * too short for its media sequence to have advanced yet (#321). */
  receiverReplaced(): void {
    this.mediaPlaylistUrl = null;
    this.lastMediaSequence = null;
    if (this.savedSegments.size > 0) this.run++;
  }

  isRunning(): boolean {
    return this.running;
  }

  getStreamId(): string {
    return this.streamId;
  }

  getPartNumber(): number {
    return this.partNumber;
  }

  hasSegments(): boolean {
    return this.segmentOrder.length > 0;
  }

  /** Return the ordered list of saved segments with MinIO keys and wall-clock timestamps. */
  getSegmentTimeline(): { filename: string; duration: number; savedAt: number; key: string }[] {
    return this.segmentOrder.map((s) => ({
      filename: s.filename,
      duration: s.duration,
      savedAt: s.savedAt,
      key: `${this.streamId}/p${this.partNumber}_${s.filename}`,
    }));
  }

  // --- private ---

  private stopTimer(): void {
    this.running = false;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  async pollOnce(): Promise<void> {
    // Step 1: Resolve media playlist URL (handles master → media redirect)
    const playlistUrl = await this.resolveMediaPlaylistUrl();
    if (!playlistUrl) return;

    // Step 2: Fetch the media playlist
    let manifestText: string;
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 3000);
      const res = await fetch(playlistUrl, { signal: controller.signal });
      clearTimeout(timeout);
      if (!res.ok) {
        if (res.status !== 404) {
          this.logger.warn(`Media playlist fetch ${res.status} for ${this.streamId}`);
        }
        return;
      }
      manifestText = await res.text();
    } catch (err) {
      this.logger.warn(err, `Media playlist fetch failed for ${this.streamId}`);
      return;
    }

    // A media sequence that goes backwards means ffmpeg started over and is
    // reusing segment names from the start.
    const sequence = parseMediaSequence(manifestText);
    if (sequence !== null) {
      if (this.lastMediaSequence !== null && sequence < this.lastMediaSequence) {
        this.run++;
        this.logger.info(
          `Feed for ${this.streamId} part ${this.partNumber} started over (sequence ${this.lastMediaSequence} -> ${sequence}): run ${this.run}`,
        );
      }
      this.lastMediaSequence = sequence;
    }

    // Step 3: Parse and download new segments
    const segments = parseSegments(manifestText).map((s) => ({
      ...s,
      source: s.filename,
      filename: nameInRun(s.filename, this.run),
    }));
    const newSegments = segments.filter((s) => !this.savedSegments.has(s.filename));

    for (const { source, ...seg } of newSegments) {
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 5000);
        const res = await fetch(`${this.segmentBaseUrl}${source}`, {
          signal: controller.signal,
        });
        clearTimeout(timeout);
        if (!res.ok) {
          this.logger.warn(`Segment download ${res.status}: ${seg.filename}`);
          continue;
        }
        const ab = await res.arrayBuffer();
        const data = Buffer.from(ab);
        const name = `p${this.partNumber}_${seg.filename}`;
        await this.minio.uploadBuffer(`${this.streamId}/${name}`, data, "video/mp2t");

        this.savedSegments.add(seg.filename);
        this.segmentOrder.push({ ...seg, savedAt: Date.now() });
        this.dirty = true;
        this.scoreboard.add(data, name);
        this.logger.info(`Saved segment ${seg.filename} (${ab.byteLength} bytes)`);
      } catch (err) {
        this.logger.warn(err, `Failed to save segment ${seg.filename}`);
      }
    }

    await this.checkpoint();
    await this.saveScoreboard();
  }

  /** The figures are an extra: whatever goes wrong with them, the recording goes on. */
  private async saveScoreboard(options?: { now: boolean }): Promise<void> {
    try {
      await this.scoreboard.save(options);
    } catch (err) {
      this.logger.warn(err, `Could not save the scoreboard of ${this.streamId} part ${this.partNumber}`);
    }
  }

  markLatestCard(): Promise<string | undefined> {
    const secondsToLiveEdge = new Map<string, number>();
    let age = 0;
    for (let i = this.segmentOrder.length - 1; i >= 0 && age <= SILENT_AFTER_S; i--) {
      const { filename, duration } = this.segmentOrder[i];
      if (runOf(filename) !== this.run) break;
      age += duration;
      secondsToLiveEdge.set(`p${this.partNumber}_${filename}`, age);
    }
    return this.scoreboard.markLatestCard(secondsToLiveEdge);
  }

  /** What each saved segment says about the hall's scoreboard, in order. */
  getScoreboard(): SegmentScoreboard[] {
    return this.scoreboard.list();
  }

  /**
   * Resolve the actual media playlist URL. On first call, fetches the master
   * playlist to discover the variant URL with session token. Caches the result.
   */
  private async resolveMediaPlaylistUrl(): Promise<string | null> {
    if (this.mediaPlaylistUrl) return this.mediaPlaylistUrl;

    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 3000);
      const res = await fetch(this.manifestUrl, { signal: controller.signal });
      clearTimeout(timeout);
      if (!res.ok) {
        if (res.status !== 404) {
          this.logger.warn(`Manifest fetch ${res.status} for ${this.streamId}`);
        }
        return null;
      }
      const text = await res.text();

      // Check if this is a master playlist (contains #EXT-X-STREAM-INF)
      const mediaUrl = extractMediaPlaylistUrl(text, this.segmentBaseUrl.replace(/\/$/, ""));
      if (mediaUrl) {
        this.mediaPlaylistUrl = mediaUrl;
        this.logger.info(`Resolved media playlist: ${mediaUrl}`);
        return mediaUrl;
      }

      // It's already a media playlist — use the original URL
      this.mediaPlaylistUrl = this.manifestUrl;
      return this.manifestUrl;
    } catch (err) {
      this.logger.warn(err, `Manifest resolve failed for ${this.streamId}`);
      return null;
    }
  }

  private async buildAndUploadManifest(): Promise<string | null> {
    if (this.segmentOrder.length === 0) {
      this.logger.info(`No segments collected for ${this.streamId} part ${this.partNumber}`);
      return null;
    }

    const maxDuration = Math.ceil(
      Math.max(...this.segmentOrder.map((s) => s.duration)),
    );

    const lines = [
      "#EXTM3U",
      "#EXT-X-VERSION:3",
      "#EXT-X-PLAYLIST-TYPE:VOD",
      `#EXT-X-TARGETDURATION:${maxDuration}`,
      "#EXT-X-MEDIA-SEQUENCE:0",
    ];

    for (const seg of this.segmentOrder) {
      lines.push(`#EXTINF:${seg.duration.toFixed(6)},`);
      lines.push(`p${this.partNumber}_${seg.filename}`);
    }

    lines.push("#EXT-X-ENDLIST");

    const manifest = lines.join("\n") + "\n";
    const key = `${this.streamId}/p${this.partNumber}.m3u8`;
    await this.minio.uploadBuffer(key, manifest, "application/vnd.apple.mpegurl");
    this.logger.info(`Uploaded part manifest ${key} (${this.segmentOrder.length} segments)`);
    return key;
  }
}
