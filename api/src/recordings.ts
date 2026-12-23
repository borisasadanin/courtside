/**
 * Local recordings from the cameras: which there are, how far each has come,
 * and one of them at a time being made into a replay (#285–#292, #295, #298).
 *
 * The phone sends a manifest, asks what is missing, uploads that straight to
 * storage and says when it is done (docs/local-recording.md, section 3). What
 * is told here survives a restart: the list of recordings is in
 * config/recordings.json, everything about one of them under uploads/<id>/.
 *
 * Nothing here may disturb a broadcast. Processing runs in the background, one
 * recording and one piece at a time, and whatever goes wrong ends in the log
 * and on the recording's own status.
 */
import crypto from "node:crypto";
import { defaultAwayTeam, defaultHomeTeam } from "./club-config.js";
import { JsonFile } from "./pending-clips.js";
import { filesOf, highlightFiles, totalBytes, type Manifest } from "./recording-manifest.js";
import {
  deleteOldReplay, filmsWith, manifestKey, MatchGone, matchRemoved, NotUploaded, NotYet, processRecording, RecordingFailed, uploadPrefix, whyNeeded,
  type RecordingServices,
} from "./recording-job.js";
import { filmedIn, follow, sameMatch, sameTold, toldIn, withTold, type Told } from "./recording-told.js";
import { clock } from "./recording-timeline.js";
import type { VodEntry } from "./types.js";

export const RECORDINGS_KEY = "config/recordings.json";

const DAY_MS = 24 * 60 * 60 * 1000;
/** The old replay and the uploaded pieces are kept this long after the swap, and the recording is listed as long. */
export const KEEP_AFTER_SWAP_MS = 7 * DAY_MS;
/** An upload nobody has touched for this long is deleted. */
export const ABANDONED_MS = 30 * DAY_MS;
/** A finished recording is remembered this long, so that a phone that comes back late is told to delete its files. */
const FORGET_MS = 365 * DAY_MS;
export const UPLOAD_URL_SECONDS = 24 * 60 * 60;
/** Most files one request gets addresses for. */
export const MAX_URLS = 200;
/** Far more than a camera ever has waiting; a stop for one gone wrong. */
export const MAX_OPEN_PER_CAMERA = 100;

/** While a broadcast is being finished, look again this often. */
const NOT_YET_MS = 30_000;
/** After trouble with storage: 30 s, then twice as long each time, at most this. */
const MAX_RETRY_MS = 10 * 60_000;
/** Then it is given up, until the phone asks again. About an hour. */
const MAX_TRIES = 10;
/** A manifest older than the newest by less than this was held up on the way. By more, the phone's clock has been set. */
const HELD_UP_MS = 10 * 60_000;

export type RecordingState = "waiting" | "processing" | "done" | "not_needed" | "failed" | "deleted";

/** A recording in config/recordings.json. */
export interface RecordingRecord {
  recordingId: string;
  /** Who sent it first: "device:<id>", or "api-key". Nobody else may touch it. */
  owner: string;
  mode: "live" | "local";
  streamIds: string[];
  /** The replay it becomes. For a match that was never broadcast it is chosen when the work begins. */
  streamId: string | null;
  matchId?: string;
  homeTeam: string;
  awayTeam: string;
  matchDate: string;
  cameraName: string;
  state: RecordingState;
  need: "all" | "none";
  final: boolean;
  /** What the phone has asked for and is not done. */
  wants?: "clips" | "all";
  receivedBytes: number;
  totalBytes: number;
  skewMs: number;
  error: string | null;
  createdAt: string;
  /** Last touched by the phone. */
  updatedAt: string;
  /** When it became done, not_needed or deleted. */
  settledAt?: string;
  /** Its files are gone from storage. */
  cleaned?: boolean;
  /** How many times the phone has asked for something to be made of it. */
  attempt?: number;
  /** Its replay is the one viewers get, also when the state is `failed`: the old one is to be cleaned away. */
  swapped?: boolean;
  /** What the newest manifest says of which match it was and how it ended, and when that was sent. */
  told?: Told;
  toldAt?: string;
  /** What the replay follows of that. */
  followed?: Told;
  /** The rest of the manifest, as a checksum: the pictures cannot change when they are being made into a replay. */
  filmed?: string;
}

/** What the phone is told. */
export interface RecordingStatus {
  recordingId: string;
  state: RecordingState;
  need: "all" | "none";
  missing: string[];
  streamId: string | null;
  receivedBytes: number;
  totalBytes: number;
  error: string | null;
  /** In the answer to a manifest: whether the platform has what it says. */
  manifestAccepted?: boolean;
}

/** A refused request, with the HTTP status, a code and a text for the photographer. */
export class RecordingError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

/**
 * A stream's id as the platform makes them (streams.ts). What a phone sends, and
 * what is stored of it, is a folder's name only if it looks like this.
 */
const STREAM_ID = /^[0-9a-f]{8}$/;
const isStreamId = (id: string | null | undefined): id is string => typeof id === "string" && STREAM_ID.test(id);

const futureDate = () => new RecordingError(400, "invalid_manifest", "Matchens datum ligger i framtiden. Kontrollera telefonens klocka.");
const unknown = () => new RecordingError(404, "not_found", "Inspelningen finns inte på plattformen.");
/**
 * A private team's match is only shown live. A refusal and nothing else: on
 * `not_needed` or `deleted` the phone would delete the only film there is.
 */
const LIVE_ONLY = "Laget visas bara live. Därför tas inspelningen inte emot. Filmen finns kvar i telefonen.";
const liveOnly = () => new RecordingError(409, "live_only", LIVE_ONLY);
const settled = (state: RecordingState) => state === "done" || state === "not_needed" || state === "deleted";

export class Recordings {
  private readonly file: JsonFile<RecordingRecord[]>;
  /** Manifests arrive one at a time, so the first camera to send one is the only first. */
  private arriving: Promise<unknown> = Promise.resolve();
  private queue: string[] = [];
  private running: Promise<void> | null = null;
  /** The one being worked on. */
  private current: string | null = null;
  /** Deleted while being processed: the run stops at its next step. */
  private readonly gone = new Set<string>();
  /** Not cleaned because the replay is missing; told once. */
  private readonly kept = new Set<string>();
  private readonly tries = new Map<string, number>();
  private readonly timers = new Map<string, NodeJS.Timeout>();

  constructor(private readonly services: RecordingServices) {
    this.file = new JsonFile(services.storage, RECORDINGS_KEY, () => []);
  }

  private get storage() {
    return this.services.storage;
  }

  private async find(recordingId: string): Promise<RecordingRecord | undefined> {
    return (await this.file.read()).find((r) => r.recordingId === recordingId);
  }

  private async own(owner: string, recordingId: string): Promise<RecordingRecord> {
    const record = await this.find(recordingId);
    if (!record) throw unknown();
    if (record.owner !== owner) throw new RecordingError(403, "not_yours", "Inspelningen hör till en annan kamera.");
    return record;
  }

  /** Change one record. Nothing happens when it is gone. */
  private async patch(recordingId: string, change: Partial<RecordingRecord> | ((r: RecordingRecord) => Partial<RecordingRecord> | null)): Promise<RecordingRecord | undefined> {
    return this.file.update((all) => {
      const i = all.findIndex((r) => r.recordingId === recordingId);
      if (i === -1) return false;
      const update = typeof change === "function" ? change(all[i]) : change;
      // What the admin deleted stays deleted, whatever was under way.
      if (!update || (all[i].state === "deleted" && update.state && update.state !== "deleted")) return false;
      const next = { ...all[i], ...update };
      return { value: all.map((r, j) => (j === i ? next : r)), result: next };
    });
  }

  private timestamp(): string {
    return new Date(this.services.now()).toISOString();
  }

  // --- From the phone ---

  /** POST /api/recordings. The same manifest again changes nothing. */
  submit(owner: string, manifest: Manifest): Promise<RecordingStatus> {
    return this.inTurn(() => this.receive(owner, manifest));
  }

  /** One request at a time, so that work never begins on a manifest that is being exchanged. */
  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const run = this.arriving.then(work);
    this.arriving = run.catch(() => {});
    return run;
  }

  private async receive(owner: string, manifest: Manifest): Promise<RecordingStatus> {
    const { storage, services } = this;
    const { recordingId } = manifest;
    const all = await this.file.read();
    const before = all.find((r) => r.recordingId === recordingId);
    if (before && before.owner !== owner) throw new RecordingError(403, "not_yours", "Inspelningen hör till en annan kamera.");
    const answer = async (record: RecordingRecord, accepted: boolean, known?: Manifest): Promise<RecordingStatus> =>
      ({ ...(await this.statusOf(record, known)), manifestAccepted: accepted });
    // Off by the phone's clock, and by the time the request took: the shortest seen is nearest.
    const seen = services.now() - Date.parse(manifest.sentAt);
    const skewMs = before && Math.abs(before.skewMs - seen) < 60_000 ? Math.min(before.skewMs, seen) : seen;
    const told = toldIn(manifest, skewMs, services.now());
    const filmed = filmedIn(manifest);
    if (before) {
      const same = manifest.final && before.filmed === filmed && !!before.told && sameTold(before.told, told);
      if (before.state === "deleted") return answer(before, false);
      // An older one that was held up on the way.
      const behind = Date.parse(before.toldAt ?? "") - Date.parse(manifest.sentAt);
      if (before.final && (!manifest.final || (behind > 0 && behind < HELD_UP_MS))) return answer(before, same);
      // Decided already, or being worked on: only which match it was and the result can still change.
      if (settled(before.state) || before.state === "processing") return this.retold(owner, before, manifest, told, filmed, answer);
    }
    if (await this.services.isPrivate?.(manifest)) throw liveOnly();
    if (!before && all.filter((r) => r.owner === owner && !settled(r.state)).length >= MAX_OPEN_PER_CAMERA) {
      throw new RecordingError(429, "too_many", "Kameran har för många inspelningar som inte är klara.");
    }
    if (Date.parse(manifest.matchDate) > services.now() + 2 * DAY_MS) {
      throw futureDate();
    }

    const { gone, film, streamIds } = await this.matchOf(owner, manifest);
    const matchId = streamIds.length > 0 ? film[0]?.matchId ?? manifest.matchId : manifest.matchId;
    // Built on the record as it is when it is written: while this was found out
    // the admin may have deleted the match, or the work on it have got further.
    const recordOn = (before: RecordingRecord | undefined): RecordingRecord => ({
      recordingId,
      owner,
      mode: manifest.mode,
      streamIds,
      streamId: film.find((e) => streamIds.includes(e.id))?.id ?? streamIds[0] ?? before?.streamId ?? null,
      ...(matchId && { matchId }),
      homeTeam: film[0]?.homeTeam ?? (manifest.team || defaultHomeTeam),
      awayTeam: film[0]?.awayTeam ?? (manifest.opponent || defaultAwayTeam),
      matchDate: film[0]?.matchDate ?? manifest.matchDate,
      cameraName: manifest.cameraName,
      state: before?.state ?? "waiting",
      need: "all",
      final: manifest.final,
      ...(before?.wants && { wants: before.wants }),
      receivedBytes: before?.receivedBytes ?? 0,
      totalBytes: totalBytes(manifest),
      skewMs,
      error: before?.error ?? null,
      ...(before?.attempt && { attempt: before.attempt }),
      ...(before?.swapped && { swapped: true }),
      told, toldAt: manifest.sentAt, filmed, followed: before?.followed ?? told,
      createdAt: before?.createdAt ?? this.timestamp(),
      updatedAt: this.timestamp(),
    });
    if (gone) {
      await this.put(recordingId, recordOn);
      return answer((await this.markDeleted(recordingId))!, false);
    }
    await storage.uploadBuffer(manifestKey(recordingId), JSON.stringify(manifest), "application/json");
    const { record, written } = await this.put(recordingId, recordOn);
    if (written) {
      // A replay that is there although not all of it could be used, or the result of the broadcast's.
      await this.catchUp(recordingId);
      return answer(await this.decide((await this.find(recordingId)) ?? record, manifest, film), true, manifest);
    }
    // Settled meanwhile, so only some of it may change.
    if (record.state !== "deleted") return this.receive(owner, manifest);
    // Deleted meanwhile: what was just stored says which match it was.
    await storage.deletePrefix(uploadPrefix(recordingId));
    return answer(record, false);
  }

  /**
   * The photographer has said which match it was, or how it ended, when the
   * recording is already a replay or becoming one (#298). While it is becoming
   * one, the work looks at what was said just before it is ready, and again after.
   */
  private async retold(
    owner: string, before: RecordingRecord, manifest: Manifest, told: Told, filmed: string,
    answer: (record: RecordingRecord, accepted: boolean) => Promise<RecordingStatus>,
  ): Promise<RecordingStatus> {
    const { recordingId, state } = before;
    if (!before.told || !before.followed || before.filmed !== filmed) return answer(before, false);
    // Of one that was broadcast, the stream says which match it is.
    const local = before.streamIds.length === 0;
    if (local && !sameMatch(before.told, told)) {
      // A match the admin has removed does not come back, and the replay stays where it is.
      if (await matchRemoved(this.services, { matchId: told.matchId, streamIds: [] })) return answer(before, false);
      if (Date.parse(told.matchDate) > this.services.now() + 2 * DAY_MS) throw futureDate();
    }
    const next = await this.patch(recordingId, (r) => (r.state !== state ? null : {
      told, toldAt: manifest.sentAt,
      ...(local && !sameMatch(before.told!, told) && {
        matchId: told.matchId, homeTeam: told.team || defaultHomeTeam, awayTeam: told.opponent || defaultAwayTeam, matchDate: told.matchDate,
      }),
    }));
    // It has become ready, or been deleted, in this moment.
    if (!next) return this.receive(owner, manifest);
    if (state !== "processing") await this.catchUp(recordingId);
    return answer((await this.find(recordingId)) ?? next, true);
  }

  /** Make the replay follow what the phone has said since it was made. */
  private async catchUp(recordingId: string): Promise<void> {
    for (;;) {
      const r = await this.find(recordingId);
      if (!r || r.state === "deleted" || !r.told || !r.followed || sameTold(r.told, r.followed)) return;
      const { told } = r;
      const match = await follow(this.services, {
        recordingId, owner: r.owner, streamId: r.streamId, streamIds: r.streamIds.filter(isStreamId), before: r.followed, now: told,
        awaited: async (m) => (await this.file.read()).some((o) =>
          o.recordingId !== recordingId && o.streamIds.length === 0 && !settled(o.state) &&
          (o.matchId ? o.matchId === m.id : o.matchDate === m.date && o.homeTeam === m.ownTeam.name && o.awayTeam === m.opponent.name)),
      });
      await this.patch(recordingId, (now) => (now.state === "deleted" ? null : {
        followed: told,
        ...(match && sameTold(now.told, told) && { matchId: match.id, homeTeam: match.ownTeam.name, awayTeam: match.opponent.name, matchDate: match.date }),
      }));
    }
  }

  /** Write down how the work ended, once the replay follows all that has been said: nobody would look again. */
  private async finish(recordingId: string, update: (r: RecordingRecord) => Partial<RecordingRecord> | null): Promise<void> {
    for (let late = true; late; ) {
      await this.catchUp(recordingId);
      late = false;
      await this.patch(recordingId, (r) => {
        if (r.state === "deleted" || sameTold(r.told, r.followed)) return update(r);
        late = true;
        return null;
      });
    }
  }

  /** Store what `build` makes of the record, unless it has been settled or work has begun on it since it was read. */
  private async put(recordingId: string, build: (before: RecordingRecord | undefined) => RecordingRecord): Promise<{ record: RecordingRecord; written: boolean }> {
    let kept: RecordingRecord | undefined;
    const record = await this.file.update((all) => {
      const before = all.find((r) => r.recordingId === recordingId);
      if (before && (settled(before.state) || before.state === "processing")) {
        kept = before;
        return false;
      }
      const next = build(before);
      return { value: before ? all.map((r) => (r === before ? next : r)) : [...all, next], result: next };
    });
    return record ? { record, written: true } : { record: kept!, written: false };
  }

  /**
   * The broadcast recordings the phone says are its match. Refused when they
   * are another camera's. `gone` only when their deletion is noted: one that is
   * merely unknown has lost its entry, and the phone's recording may be all
   * there is of the match. `streamIds` are those that can have been a stream.
   */
  private async matchOf(owner: string, manifest: Manifest): Promise<{ gone: boolean; film: VodEntry[]; streamIds: string[] }> {
    const { storage, streams, deletedMarks, log } = this.services;
    // An unknown one becomes a folder in storage, so it must be an id the platform makes.
    const streamIds = manifest.streamIds.filter(isStreamId);
    for (const id of [manifest.recordingId, ...streamIds]) {
      if (await deletedMarks.has("stream", id)) return { gone: true, film: [], streamIds };
    }
    if (await matchRemoved(this.services, { matchId: manifest.matchId, streamIds })) return { gone: true, film: [], streamIds };
    if (streamIds.length === 0) return { gone: false, film: [], streamIds };

    const entries = await storage.readVodIndex();
    for (const id of streamIds) {
      const known = entries.find((e) => e.id === id) ?? streams.get(id);
      if (!known) {
        log.warn(`Recording ${manifest.recordingId} names stream ${id}, which is not known`);
      } else if (owner.startsWith("device:")) {
        // Filmed before cameras were noted, or before the phone was paired: at
        // least it must be the same time.
        const here = known.cameraId && !known.cameraId.startsWith("app:")
          ? known.cameraId === owner.slice("device:".length)
          : this.sameTime(known, manifest);
        if (!here) throw new RecordingError(403, "not_yours", "Matchen filmades med en annan kamera.");
      }
    }
    return { gone: false, film: filmsWith(entries, streamIds), streamIds };
  }

  private sameTime(entry: Pick<VodEntry, "createdAt">, manifest: Manifest): boolean {
    const skew = this.services.now() - Date.parse(manifest.sentAt);
    const started = Date.parse(entry.createdAt);
    const hour = 60 * 60 * 1000;
    return started > Date.parse(manifest.startedAt) + skew - hour && started < Date.parse(manifest.endedAt ?? manifest.sentAt) + skew + hour;
  }

  /** Whether the upload is needed (#288). Only a whole recording can be found not to be. */
  private async decide(record: RecordingRecord, manifest: Manifest, film: VodEntry[]): Promise<RecordingRecord> {
    const { services } = this;
    if (!manifest.final || record.state !== "waiting" || record.wants) return record;
    let why: string | null;
    try {
      why = await whyNeeded(services, manifest, film, record.skewMs);
    } catch (err) {
      why = err instanceof NotYet ? err.message : "it could not be told";
      if (!(err instanceof NotYet)) services.log.warn(err, `Recording ${record.recordingId}: could not tell whether it is needed`);
    }
    if (why) {
      services.log.info(`Recording ${record.recordingId} is needed: ${why}`);
      return record;
    }
    services.log.info(`Recording ${record.recordingId} is not needed: the broadcast was whole and as good`);
    // Should viewers have been told that more of it comes (#300), it does not.
    const matchId = film[0]?.matchId ?? record.matchId;
    if (matchId) {
      await services.matches.recordingOnlyOver(matchId, record.owner, record.recordingId)
        .catch((err) => services.log.warn(err, `Recording ${record.recordingId}: could not take back that the match comes later`));
    }
    return (await this.patch(record.recordingId, (r) =>
      // Asked to work on it after all, or deleted, while this was found out
      r.state === "waiting" && !r.wants ? { state: "not_needed", need: "none", settledAt: this.timestamp() } : null)) ?? (await this.find(record.recordingId)) ?? record;
  }

  /** GET /api/recordings/:id */
  async status(owner: string, recordingId: string): Promise<RecordingStatus> {
    const record = await this.own(owner, recordingId);
    if (record.state !== "waiting") return this.statusOf(record);
    const manifest = await this.manifest(recordingId);
    // Asked again while nothing has been sent: the broadcast may have been finished since.
    if (record.final && record.receivedBytes === 0) {
      const { gone, film } = await this.matchOf(owner, manifest);
      if (gone) return this.statusOf((await this.markDeleted(recordingId)) ?? record);
      return this.statusOf(await this.decide(record, manifest, film), manifest);
    }
    return this.statusOf(record, manifest);
  }

  private async manifest(recordingId: string): Promise<Manifest> {
    const raw = await this.storage.readFileIfExists(manifestKey(recordingId));
    // Cut off between the two writes, or cleaned away: the phone sends it again.
    if (raw === null) throw unknown();
    return JSON.parse(raw) as Manifest;
  }

  private async statusOf(record: RecordingRecord, known?: Manifest): Promise<RecordingStatus> {
    let missing: string[] = [];
    let { receivedBytes } = record;
    if (record.state === "waiting" || record.state === "failed") {
      const manifest = known ?? (await this.manifest(record.recordingId));
      const sizes = await this.storage.listSizes(`${uploadPrefix(record.recordingId)}p`);
      const files = filesOf(manifest);
      receivedBytes = 0;
      const left = new Set<string>();
      for (const [name, bytes] of files) {
        if (sizes.get(uploadPrefix(record.recordingId) + name) === bytes) receivedBytes += bytes;
        else left.add(name);
      }
      missing = [...new Set([...highlightFiles(manifest), ...files.keys()])].filter((name) => left.has(name));
      // Files that keep coming are a sign of life; the list in the admin view shows them too.
      if (receivedBytes !== record.receivedBytes) await this.patch(record.recordingId, { receivedBytes, updatedAt: this.timestamp() });
    }
    return {
      recordingId: record.recordingId,
      state: record.state,
      need: record.need,
      missing,
      // Until the replay of a match that was never broadcast can be opened, it has none.
      streamId: record.streamIds.length > 0 || record.state === "done" || record.swapped ? record.streamId : null,
      receivedBytes,
      totalBytes: record.totalBytes,
      error: record.error,
    };
  }

  /** POST /api/recordings/:id/upload-urls */
  async uploadUrls(owner: string, recordingId: string, names: string[]): Promise<{ contentType: string; expiresAt: string; urls: Record<string, string> }> {
    const record = await this.own(owner, recordingId);
    if (record.state !== "waiting" && record.state !== "failed") {
      throw new RecordingError(409, "not_waiting", "Inspelningen behöver inte laddas upp.");
    }
    const manifest = await this.manifest(recordingId);
    if (await this.services.isPrivate?.(withTold(manifest, record.told))) throw liveOnly();
    const files = filesOf(manifest);
    const urls: Record<string, string> = {};
    for (const name of names) {
      // Only names the manifest gives are ever made into a key.
      if (!files.has(name)) throw new RecordingError(400, "unknown_file", "Filen hör inte till inspelningen.");
      urls[name] = await this.storage.presignPut(uploadPrefix(recordingId) + name, "video/mp4", UPLOAD_URL_SECONDS);
    }
    await this.patch(recordingId, { updatedAt: this.timestamp() });
    return { contentType: "video/mp4", expiresAt: new Date(this.services.now() + UPLOAD_URL_SECONDS * 1000).toISOString(), urls };
  }

  /** POST /api/recordings/:id/complete. `accepted` is false when something is missing. */
  async complete(owner: string, recordingId: string, scope: "clips" | "all"): Promise<{ accepted: boolean; status: RecordingStatus }> {
    const record = await this.own(owner, recordingId);
    if (record.state !== "waiting" && record.state !== "failed") {
      this.wake(record);
      return { accepted: true, status: await this.statusOf(record) };
    }
    return this.inTurn(() => this.begin(owner, recordingId, scope));
  }

  private async begin(owner: string, recordingId: string, scope: "clips" | "all"): Promise<{ accepted: boolean; status: RecordingStatus }> {
    const record = await this.own(owner, recordingId);
    if (record.state !== "waiting" && record.state !== "failed") return { accepted: true, status: await this.statusOf(record) };
    const manifest = await this.manifest(recordingId);
    if (!manifest.final) throw new RecordingError(409, "not_final", "Matchen filmas fortfarande.");
    if (await this.services.isPrivate?.(withTold(manifest, record.told))) throw liveOnly();
    const status = await this.statusOf(record, manifest);
    const wanted = scope === "all" ? status.missing : highlightFiles(manifest).filter((name) => status.missing.includes(name));
    if (wanted.length > 0) return { accepted: false, status: { ...status, missing: wanted } };

    this.tries.delete(recordingId);
    const next = await this.patch(recordingId, (r) => {
      // Another request, or the admin, was quicker.
      if (r.state !== "waiting" && r.state !== "failed") return null;
      // Asked anew: what could not be used the last time is tried again.
      const attempt = (r.attempt ?? 0) + 1;
      return scope === "all"
        ? { state: "processing", wants: "all", attempt, error: null, receivedBytes: r.totalBytes, updatedAt: this.timestamp() }
        : { wants: r.wants ?? "clips", attempt, updatedAt: this.timestamp() };
    });
    if (next) this.enqueue(recordingId);
    return { accepted: true, status: await this.statusOf(next ?? (await this.own(owner, recordingId)), manifest) };
  }

  // --- For the admin ---

  /** GET /api/admin/recordings, newest first. */
  async list(): Promise<Record<string, unknown>[]> {
    const now = this.services.now();
    return (await this.file.read())
      .filter((r) => r.state !== "deleted" && !(r.settledAt && now - Date.parse(r.settledAt) > KEEP_AFTER_SWAP_MS))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((r) => ({
        recordingId: r.recordingId,
        streamId: r.streamIds.length > 0 || r.state === "done" || r.swapped ? r.streamId : null,
        matchId: r.matchId ?? null,
        homeTeam: r.homeTeam,
        awayTeam: r.awayTeam,
        matchDate: r.matchDate,
        cameraName: r.cameraName,
        mode: r.mode,
        state: r.state,
        need: r.need,
        receivedBytes: r.receivedBytes,
        totalBytes: r.totalBytes,
        updatedAt: r.updatedAt,
        error: r.error,
        // `failed`, and yet shown: the old replay is not the one viewers get
        ...(r.state === "failed" && r.swapped && { swapped: true }),
      }));
  }

  /**
   * The admin deleted a match: its uploads go too, and one still coming is
   * answered `deleted`. Called before the match's own files are deleted.
   */
  async matchDeleted(streamIds: string[]): Promise<void> {
    for (const r of await this.file.read()) {
      if (r.state !== "deleted" && [r.streamId, ...r.streamIds].some((id) => id !== null && streamIds.includes(id))) await this.markDeleted(r.recordingId);
    }
  }

  /**
   * The admin removed a match from the schedule. What a camera filmed of it
   * without broadcasting, and has not finished sending, must not bring it back.
   */
  async matchRemoved(matchId: string): Promise<void> {
    for (const r of await this.file.read()) {
      if (r.matchId === matchId && r.mode === "local" && r.streamIds.length === 0 && !settled(r.state)) await this.markDeleted(r.recordingId);
    }
  }

  /** Only the id and the owner are kept, to answer the phone with: nothing about the match. */
  private async markDeleted(recordingId: string): Promise<RecordingRecord | undefined> {
    this.gone.add(recordingId);
    const record = await this.patch(recordingId, {
      state: "deleted", need: "none", error: null, wants: undefined, matchId: undefined,
      homeTeam: "", awayTeam: "", matchDate: "", cameraName: "", receivedBytes: 0, settledAt: this.timestamp(),
      told: undefined, toldAt: undefined, followed: undefined, filmed: undefined,
    });
    // Remembered also when the list one day has forgotten it.
    await this.services.deletedMarks.mark("stream", [recordingId], this.services.now());
    await this.storage.deletePrefix(uploadPrefix(recordingId));
    return record;
  }

  // --- Processing ---

  /** At start-up: go on with what was asked for before the restart. */
  async resume(): Promise<void> {
    for (const r of await this.file.read()) if (r.wants) this.enqueue(r.recordingId);
  }

  private enqueue(recordingId: string): void {
    clearTimeout(this.timers.get(recordingId));
    this.timers.delete(recordingId);
    if (!this.queue.includes(recordingId)) this.queue.push(recordingId);
    this.running ??= this.drain().finally(() => { this.running = null; });
  }

  /**
   * Go on with a recording whose work has stopped. When storage is away for
   * longer than it is tried, not even that it failed can be written down.
   */
  private wake(r: RecordingRecord): void {
    const { recordingId } = r;
    if (!r.wants || settled(r.state)) return;
    if (this.current === recordingId || this.queue.includes(recordingId) || this.timers.has(recordingId)) return;
    this.tries.delete(recordingId);
    this.enqueue(recordingId);
  }

  private later(recordingId: string, ms: number): void {
    clearTimeout(this.timers.get(recordingId));
    const timer = setTimeout(() => this.enqueue(recordingId), ms);
    timer.unref?.();
    this.timers.set(recordingId, timer);
  }

  /** Resolves when nothing is being processed. For the tests. */
  async idle(): Promise<void> {
    while (this.running) await this.running;
  }

  private async drain(): Promise<void> {
    for (let id = this.queue.shift(); id; id = this.queue.shift()) {
      this.current = id;
      try {
        await this.process(id);
      } catch (err) {
        // Not even its status could be written: storage is away.
        this.services.log.error(err, `Recording ${id}: processing stopped`);
        this.retry(id);
      } finally {
        this.current = null;
      }
    }
  }

  /** Try again later. False when it has been tried enough. */
  private retry(recordingId: string): boolean {
    const tries = (this.tries.get(recordingId) ?? 0) + 1;
    this.tries.set(recordingId, tries);
    if (tries >= MAX_TRIES) return false;
    this.later(recordingId, Math.min(MAX_RETRY_MS, 30_000 * 2 ** (tries - 1)));
    return true;
  }

  private async process(recordingId: string): Promise<void> {
    const { services } = this;
    let record = await this.find(recordingId);
    if (!record?.wants || settled(record.state)) return;
    if (!isStreamId(record.streamId) || !record.streamIds.every(isStreamId)) {
      // A match that was never broadcast: its replay's id, chosen once.
      record = await this.patch(recordingId, (r) => {
        const streamIds = r.streamIds.filter(isStreamId);
        return { streamIds, streamId: isStreamId(r.streamId) ? r.streamId : streamIds[0] ?? crypto.randomUUID().slice(0, 8) };
      });
      if (!record) return;
    }
    const scope = record.wants!;
    const started = services.now();
    // The highlights are only made early: that failing says nothing about the
    // recording, and the whole of it may have been asked for since.
    const stopped = (update: Partial<RecordingRecord>) => (r: RecordingRecord) =>
      (r.wants !== scope ? null : { wants: undefined, ...(scope === "all" && update) });
    try {
      // The team was made private after the files came: they are not used, and not kept.
      const sent = await this.manifest(recordingId);
      if (await services.isPrivate?.(withTold(sent, record.told))) {
        await this.storage.deleteKeys([...filesOf(sent).keys()].map((file) => uploadPrefix(recordingId) + file));
        await this.patch(recordingId, (r) => (r.state === "deleted" ? null : { state: "failed", wants: undefined, receivedBytes: 0, error: LIVE_ONLY }));
        services.log.info(`Recording ${recordingId}: the team is only shown live, so nothing is made of it`);
        return;
      }
      const { unusableSeconds } = await processRecording(
        services,
        {
          recordingId,
          ...(record.owner.startsWith("device:") && { cameraId: record.owner.slice("device:".length) }),
          streamIds: record.streamIds,
          streamId: record.streamId!,
          skewMs: record.skewMs,
          attempt: record.attempt ?? 0,
        },
        withTold(await this.manifest(recordingId), record.told),
        scope,
        () => { if (this.gone.has(recordingId)) throw new MatchGone(); },
        () => this.patch(recordingId, (r) => (r.swapped || r.state === "deleted" ? null : { swapped: true })),
        async (manifest) => {
          await this.catchUp(recordingId);
          return withTold(manifest, (await this.find(recordingId))?.followed);
        },
      );
      // Deleted in the very last moment: what the run wrote goes as well.
      if (this.gone.has(recordingId)) throw new MatchGone();
      this.tries.delete(recordingId);
      await this.finish(recordingId, (r) => {
        if (r.state === "deleted") return null;
        // The rest may have come while the highlights were made: then it is in line already.
        if (scope === "clips") return r.wants === "clips" ? { wants: undefined } : null;
        if (unusableSeconds > 0) {
          // The new replay is shown, as it has more of the match. But what is
          // missing from it may be on the phone, which deletes its files on `done`.
          const error = `Reprisen är bytt, men ${clock(Math.max(1, unusableSeconds))} av matchen saknas i den: de delarna av inspelningen gick inte att läsa.`;
          return { state: "failed", wants: undefined, error };
        }
        return { state: "done", need: "none", wants: undefined, error: null, settledAt: this.timestamp() };
      });
      services.log.info(`Recording ${recordingId}: ${scope} ready in ${Math.round((services.now() - started) / 1000)} s`);
    } catch (err) {
      if (err instanceof MatchGone) {
        await this.markDeleted(recordingId);
        await this.removeTraces(record);
        services.log.info(`Recording ${recordingId}: the match is deleted, so nothing is made of it`);
      } else if (err instanceof NotYet) {
        this.later(recordingId, NOT_YET_MS);
      } else if (err instanceof NotUploaded) {
        services.log.warn(`Recording ${recordingId}: ${err.message} is not in storage any more`);
        await this.finish(recordingId, stopped({ state: "waiting" }));
      } else if (err instanceof RecordingFailed) {
        services.log.warn(`Recording ${recordingId} failed: ${err.message}`);
        await this.finish(recordingId, stopped({ state: "failed", error: err.message }));
      } else {
        services.log.warn(err, `Recording ${recordingId}: trouble while processing`);
        if (!this.retry(recordingId)) {
          await this.patch(recordingId, stopped({ state: "failed", error: "Något gick fel på servern." }));
        }
      }
    }
  }

  /**
   * What a run had time to write for a match whose deletion is noted. Only what
   * is deleted itself, or was made by the run: a recording whose own deletion is
   * not noted is left alone, whether the index has it or not.
   */
  private async removeTraces(record: RecordingRecord): Promise<void> {
    const { storage, services } = this;
    const made = record.streamIds.filter(isStreamId).length === 0 ? record.streamId : null;
    for (const id of new Set([...record.streamIds, record.streamId].filter(isStreamId))) {
      if (id !== made && !(await services.deletedMarks.has("stream", id))) continue;
      await storage.removeVodEntry(id);
      await storage.removeClipEntries((c) => c.streamId === id);
      services.liveClips.delete(id);
      await storage.deletePrefix(`${id}/`);
      await storage.deletePrefix(`clips/${id}/`);
    }
  }

  // --- Cleaning ---

  /** Delete what has been kept long enough. Run at start-up and every hour. */
  async sweep(): Promise<void> {
    const { storage, services } = this;
    const now = services.now();
    const age = (iso: string | undefined) => (iso ? now - Date.parse(iso) : 0);
    for (const r of await this.file.read()) {
      try {
        if (!settled(r.state) && (await matchRemoved(services, r))) {
          await this.markDeleted(r.recordingId);
        } else if (r.wants && (r.state === "processing" || (!settled(r.state) && age(r.updatedAt) <= ABANDONED_MS))) {
          this.wake(r);
        } else if (settled(r.state)) {
          if (!r.cleaned && r.state === "deleted") {
            // An address handed out before the deletion works for a day: what came by it goes too.
            await storage.deletePrefix(uploadPrefix(r.recordingId));
            if (age(r.settledAt) > 2 * DAY_MS) await this.patch(r.recordingId, { cleaned: true });
          } else if (!r.cleaned && age(r.settledAt) > KEEP_AFTER_SWAP_MS) {
            const segments = r.state === "done" ? await deleteOldReplay(services, r.recordingId) : 0;
            if (segments === null) {
              if (!this.kept.has(r.recordingId)) services.log.warn(`Recording ${r.recordingId}: its replay is missing without having been deleted, so its files are kept`);
              this.kept.add(r.recordingId);
              continue;
            }
            const files = await storage.deletePrefix(uploadPrefix(r.recordingId));
            await this.patch(r.recordingId, { cleaned: true });
            services.log.info(`Recording ${r.recordingId}: deleted ${files} uploaded files and ${segments} segments of the old replay`);
          } else if (age(r.settledAt) > FORGET_MS) {
            await this.forget(r.recordingId);
          }
        } else if (r.state !== "processing" && age(r.updatedAt) > ABANDONED_MS) {
          // Its replay may have been swapped all the same, if only for a part of the
          // film: the old one goes as after any swap, and what was made in vain.
          if ((await deleteOldReplay(services, r.recordingId)) === null && r.swapped) continue;
          const files = await storage.deletePrefix(uploadPrefix(r.recordingId));
          await this.forget(r.recordingId);
          services.log.info(`Recording ${r.recordingId}: not touched for 30 days, deleted ${files} files`);
        }
      } catch (err) {
        services.log.warn(err, `Recording ${r.recordingId}: could not clean up, trying again in an hour`);
      }
    }
  }

  private async forget(recordingId: string): Promise<void> {
    await this.file.update((all) => ({ value: all.filter((r) => r.recordingId !== recordingId), result: undefined }));
  }

  /** Go on after a restart, then clean now and every hour. Never throws, never keeps the process alive. */
  start(): void {
    const { log } = this.services;
    this.resume().catch((err) => log.error(err, "Could not resume the local recordings"));
    const sweep = () => void this.sweep().catch((err) => log.error(err, "Could not clean up the local recordings"));
    sweep();
    setInterval(sweep, 60 * 60 * 1000).unref();
  }
}
