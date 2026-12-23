/**
 * A JSON file in storage that this process alone writes, kept in memory once
 * it has been read. The viewer app is checked on every piece of video, and
 * storage could not be asked each time. A read or write that fails throws and
 * leaves memory as it was: what is not stored is not in force.
 */
import type { JsonStorage } from "../pending-clips.js";

export class CachedFile<T> {
  private value: T | undefined;
  private loading: Promise<T> | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly storage: () => JsonStorage, readonly key: string, private readonly empty: () => T) {}

  /** What is stored. Shared: never change it in place. */
  async read(): Promise<T> {
    if (this.value !== undefined) return this.value;
    this.loading ??= (async () => {
      const raw = await this.storage().readFileIfExists(this.key);
      this.value ??= raw === null ? this.empty() : (JSON.parse(raw) as T);
      return this.value;
    })().finally(() => { this.loading = null; });
    return this.loading;
  }

  /** Change it, one change at a time. `change` returns false to leave it as it was. */
  update<R>(change: (value: T) => { value: T; result: R } | false): Promise<R | undefined> {
    const run = this.queue.then(async () => {
      const out = change(await this.read());
      if (out === false) return undefined;
      await this.storage().uploadBuffer(this.key, JSON.stringify(out.value, null, 2), "application/json");
      this.value = out.value;
      return out.result;
    });
    this.queue = run.catch(() => {});
    return run;
  }
}
