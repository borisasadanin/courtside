import { describe, expect, it } from 'vitest';
import { appendOgrafEvent, readOgrafHistory } from '../ograf-history.js';

function storage() {
  const files = new Map<string, string>();
  return { files, async readFileIfExists(key: string) { return files.get(key) ?? null; }, async uploadBuffer(key: string, body: string) { await Promise.resolve(); files.set(key, body); } };
}
const show = { version: 1, id: 'show', matchId: 'match', cameraId: 'one', matchTimeMs: 10, type: 'show-panel' };
const close = { version: 1, id: 'close', matchId: 'match', cameraId: 'two', matchTimeMs: 20, type: 'close', targetId: 'show' };
describe('OGraf history', () => {
  it('persists concurrent events once, ordered by match time, across reads', async () => {
    const s = storage();
    await Promise.all([appendOgrafEvent(s, 'film', 'match', close), appendOgrafEvent(s, 'film', 'match', show), appendOgrafEvent(s, 'film', 'match', show)]);
    expect(await readOgrafHistory(s, 'film', 'match')).toEqual([show, close]);
    await expect(appendOgrafEvent(s, 'film', 'match', { ...show, matchTimeMs: 30 })).rejects.toThrow();
  });
  it('handles old films and stores history under the film deletion prefix', async () => {
    const s = storage();
    expect(await readOgrafHistory(s, 'old', 'match')).toEqual([]);
    await appendOgrafEvent(s, 'film', 'match', show);
    await appendOgrafEvent(s, 'other', 'match', show);
    for (const key of s.files.keys()) if (key.startsWith('film/')) s.files.delete(key);
    expect(await readOgrafHistory(s, 'film', 'match')).toEqual([]);
    expect(await readOgrafHistory(s, 'other', 'match')).toEqual([show]);
  });
  it('does not overwrite corrupt history or accept an event for another match', async () => {
    const s = storage(); s.files.set('film/ograf-history.json', '{');
    await expect(appendOgrafEvent(s, 'film', 'match', show)).rejects.toThrow();
    expect(s.files.get('film/ograf-history.json')).toBe('{');
    await expect(appendOgrafEvent(s, 'film', 'wrong', show)).rejects.toThrow();
  });
});
