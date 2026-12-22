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
  it('shares history across cameras and isolates matches while reading legacy data', async () => {
    const s = storage();
    s.files.set('old/ograf-history.json', JSON.stringify([show]));
    expect(await readOgrafHistory(s, 'old', 'match')).toEqual([show]);
    await appendOgrafEvent(s, 'old', 'match', close);
    expect(await readOgrafHistory(s, 'another-camera', 'match')).toEqual([show, close]);
    const other = { ...show, matchId: 'other' };
    await appendOgrafEvent(s, 'another-camera', 'other', other);
    expect(await readOgrafHistory(s, 'old', 'other')).toEqual([other]);
    s.files.delete('ograf-history/match/history.json');
    expect(await readOgrafHistory(s, 'another-camera', 'match')).toEqual([]);
    expect(await readOgrafHistory(s, 'another-camera', 'other')).toEqual([other]);
  });
  it('does not overwrite corrupt history or accept an event for another match', async () => {
    const s = storage(); s.files.set('ograf-history/match/history.json', '{');
    await expect(appendOgrafEvent(s, 'film', 'match', show)).rejects.toThrow();
    expect(s.files.get('ograf-history/match/history.json')).toBe('{');
    await expect(appendOgrafEvent(s, 'film', 'wrong', show)).rejects.toThrow();
  });
});
