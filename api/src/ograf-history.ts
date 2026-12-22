import { validateOgrafEvent, type OgrafEvent } from './ograf-events.js';

export interface OgrafHistoryStorage {
  readFileIfExists(key: string): Promise<string | null>;
  uploadBuffer(key: string, body: string, contentType: string): Promise<unknown>;
}

/** Stable match-scoped key, independent of camera recording chains. */
export function ografHistoryKey(matchId: string): string {
  if (!matchId || matchId.includes('/') || matchId === '.' || matchId === '..') throw new Error('Invalid match id');
  return `ograf-history/${matchId}/history.json`;
}

function legacyKey(filmId: string): string {
  if (!filmId || filmId.includes('/') || filmId === '.' || filmId === '..') throw new Error('Invalid film id');
  return `${filmId}/ograf-history.json`;
}

export async function readOgrafHistory(storage: OgrafHistoryStorage, filmId: string, matchId: string): Promise<OgrafEvent[]> {
  const raw = await storage.readFileIfExists(ografHistoryKey(matchId)) ?? await storage.readFileIfExists(legacyKey(filmId));
  if (raw === null) return [];
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error('Invalid OGraf history');
  return parsed.map((entry) => {
    const event = validateOgrafEvent(entry, matchId);
    if (!event) throw new Error('Invalid OGraf history event');
    return event;
  });
}

// Serialize read-modify-write across all callers sharing a storage instance.
const locks = new WeakMap<OgrafHistoryStorage, Map<string, Promise<void>>>();
export async function appendOgrafEvent(storage: OgrafHistoryStorage, filmId: string, matchId: string, value: unknown): Promise<void> {
  const event = validateOgrafEvent(value, matchId);
  if (!event) throw new Error('Invalid OGraf event');
  const key = ografHistoryKey(matchId);
  let entries = locks.get(storage);
  if (!entries) { entries = new Map(); locks.set(storage, entries); }
  const previous = entries.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => { release = resolve; });
  entries.set(key, current);
  await previous;
  try {
    const history = await readOgrafHistory(storage, filmId, matchId);
    const existing = history.find((item) => item.id === event.id);
    if (existing) {
      if (JSON.stringify(existing) !== JSON.stringify(event)) throw new Error('OGraf event id already exists');
      return;
    }
    history.push(event);
    history.sort((a, b) => a.matchTimeMs - b.matchTimeMs || a.id.localeCompare(b.id));
    await storage.uploadBuffer(key, JSON.stringify(history), 'application/json');
  } finally {
    if (entries.get(key) === current) entries.delete(key);
    release();
  }
}
