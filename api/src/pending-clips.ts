/**
 * Highlights waiting for their picture (#267).
 *
 * A star pressed while the network was down may name a moment the platform has
 * no picture from yet. It is kept here, never shown to viewers, until the local
 * recording brings the picture or the match is deleted.
 */
export interface PendingClip {
  /** The press's own id, from the camera. */
  clientId: string;
  streamId: string;
  team: "own" | "opponent";
  label?: string;
  /** ISO, by the camera's clock. */
  pressedAt: string;
  createdAt: string;
}

export interface JsonStorage {
  readFileIfExists(key: string): Promise<string | null>;
  uploadBuffer(key: string, body: Buffer | string, contentType: string): Promise<void>;
}

/**
 * A JSON file in storage, changed one change at a time. A failed read throws
 * rather than counting as empty, so an error can never erase what is stored.
 */
export class JsonFile<T> {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly storage: JsonStorage, private readonly key: string, private readonly empty: () => T) {}

  async read(): Promise<T> {
    const raw = await this.storage.readFileIfExists(this.key);
    return raw === null ? this.empty() : (JSON.parse(raw) as T);
  }

  /** Read, change and write. `change` returns false to leave the file as it was. */
  update<R>(change: (value: T) => { value: T; result: R } | false): Promise<R | undefined> {
    const run = this.queue.then(async () => {
      const out = change(await this.read());
      if (out === false) return undefined;
      await this.storage.uploadBuffer(this.key, JSON.stringify(out.value), "application/json");
      return out.result;
    });
    this.queue = run.catch(() => {});
    return run;
  }
}

export const PENDING_CLIPS_KEY = "config/pending-clips.json";

export class PendingClips {
  private readonly file: JsonFile<PendingClip[]>;

  constructor(storage: JsonStorage) {
    this.file = new JsonFile(storage, PENDING_CLIPS_KEY, () => []);
  }

  list(): Promise<PendingClip[]> {
    return this.file.read();
  }

  async forStreams(streamIds: Iterable<string>): Promise<PendingClip[]> {
    const ids = new Set(streamIds);
    return (await this.list()).filter((c) => ids.has(c.streamId));
  }

  async find(clientId: string): Promise<PendingClip | undefined> {
    return (await this.list()).find((c) => c.clientId === clientId);
  }

  /** Keep a highlight. The same press again changes nothing. */
  async add(clip: PendingClip): Promise<void> {
    await this.file.update((all) =>
      all.some((c) => c.clientId === clip.clientId) ? false : { value: [...all, clip], result: undefined });
  }

  /** Drop the ones that match; returns them. */
  async remove(match: (clip: PendingClip) => boolean): Promise<PendingClip[]> {
    return (await this.file.update((all) => {
      const gone = all.filter(match);
      return gone.length === 0 ? false : { value: all.filter((c) => !match(c)), result: gone };
    })) ?? [];
  }
}
