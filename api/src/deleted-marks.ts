/**
 * What has been deleted on purpose (#290–#292).
 *
 * A phone may upload a match days after it was filmed. If the admin has deleted
 * the match or one of its highlights since, the upload must not bring it back.
 * Only ids are kept, random numbers that say nothing about anyone.
 */
import { JsonFile, type JsonStorage } from "./pending-clips.js";

export const DELETED_MARKS_KEY = "config/deleted-marks.json";
/** Longer than an upload can wait on a phone, in practice. */
export const DELETED_MARK_MS = 365 * 24 * 60 * 60 * 1000;

/** "match": one removed from the schedule. It may have been removed before its only recording arrived. */
export type DeletedKind = "stream" | "clip" | "match";

export class DeletedMarks {
  private readonly file: JsonFile<Record<string, string>>;

  constructor(storage: JsonStorage) {
    this.file = new JsonFile(storage, DELETED_MARKS_KEY, () => ({}));
  }

  /** Remember deletions. For a clip, the id is its `clientId`. */
  async mark(kind: DeletedKind, ids: string[], now = Date.now()): Promise<void> {
    if (ids.length === 0) return;
    await this.file.update((marks) => {
      const kept = Object.entries(marks).filter(([, at]) => now - Date.parse(at) < DELETED_MARK_MS);
      for (const id of ids) kept.push([`${kind}:${id}`, new Date(now).toISOString()]);
      return { value: Object.fromEntries(kept), result: undefined };
    });
  }

  async has(kind: DeletedKind, id: string): Promise<boolean> {
    return `${kind}:${id}` in (await this.file.read());
  }
}
