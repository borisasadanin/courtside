/**
 * Streams that were only ever live. Their metadata is gone ten minutes after
 * the end, but a phone can send its recording or a late star press days later:
 * this is how they are still known, so that nothing is made of them. Ids and
 * times only.
 */
import { minio, streamMeta } from "../state.js";
import { CachedFile } from "./cached-file.js";

export const LIVE_ONLY_KEY = "config/live-only-streams.json";
/** As long as a phone's recording is remembered (recordings.ts). With a match it is kept: that is what hides the match. */
const KEEP_MS = 365 * 24 * 60 * 60 * 1000;

export interface LiveOnlyStream {
  id: string;
  at: string;
  matchId?: string;
  /** The camera ended it: the match is over. */
  endedAt?: string;
}

let owner: unknown;
let file: CachedFile<LiveOnlyStream[]>;

function store(): CachedFile<LiveOnlyStream[]> {
  if (!file || owner !== minio) {
    owner = minio;
    file = new CachedFile(() => minio, LIVE_ONLY_KEY, () => []);
  }
  return file;
}

/** Noted, but not stored yet. In force all the same, unlike the rest of what a CachedFile holds. */
const unsaved = new Map<string, LiveOnlyStream>();
const RETRY_MS = 30_000;
let retry: NodeJS.Timeout | null = null;

export async function liveOnlyStreams(): Promise<LiveOnlyStream[]> {
  const stored = await store().read();
  return unsaved.size === 0 || owner !== unsavedIn ? stored : [...stored.filter((s) => !unsaved.has(s.id)), ...unsaved.values()];
}

let unsavedIn: unknown;

/** Note a stream when it starts, and again when it has ended. */
export async function noteLiveOnly(stream: LiveOnlyStream): Promise<void> {
  const file = store();
  if (unsavedIn !== owner) unsaved.clear();
  unsavedIn = owner;
  unsaved.set(stream.id, stream);
  await save(file);
}

/** Store what is noted, and try again until it is: a match nobody remembers was private would show. */
async function save(file: CachedFile<LiveOnlyStream[]>): Promise<void> {
  const now = [...unsaved.values()];
  try {
    await file.update((all) => {
      const since = Date.now() - KEEP_MS;
      const rest = all.filter((s) => !now.some((n) => n.id === s.id) && (!!s.matchId || Date.parse(s.at) > since));
      return { value: [...rest, ...now], result: undefined };
    });
    for (const s of now) if (unsaved.get(s.id) === s) unsaved.delete(s.id);
  } catch (err) {
    if (!retry) {
      retry = setTimeout(() => {
        retry = null;
        if (unsaved.size > 0 && file === store()) save(file).catch(() => { /* tried again */ });
      }, RETRY_MS);
      retry.unref();
    }
    throw err;
  }
}

export async function isLiveOnly(id: string): Promise<boolean> {
  const meta = streamMeta.get(id);
  if (meta) return meta.liveOnly === true;
  return (await liveOnlyStreams()).some((s) => s.id === id);
}
