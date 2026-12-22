import { describe, expect, it } from 'vitest';
import { appendOgrafEvent, readOgrafHistory } from '../ograf-history.js';
import { validateOgrafEvent } from '../ograf-events.js';

const show = { version: 1, id: 'a', matchId: 'm1', cameraId: 'cam1', type: 'show-panel', matchTimeMs: 12000 };
describe('OGraf event validation', () => {
  it('accepts shows on two cameras and a close targeting an older show', () => {
    for (const event of [show, { ...show, id: 'b', type: 'close', targetId: 'a', matchTimeMs: 14000 },
      { ...show, id: 'c', cameraId: 'cam2', type: 'show-scoreboard', durationMs: 8000 }]) {
      expect(validateOgrafEvent(event, 'm1')).toEqual(event);
    }
  });
  it('rejects incorrect identities, versions, types and times', () => {
    for (const event of [null, {}, { ...show, version: 2 }, { ...show, type: 'other' },
      { ...show, matchId: 'm2' }, { ...show, cameraId: ' ' }, { ...show, matchTimeMs: -1 },
      { ...show, matchTimeMs: Infinity }, { ...show, durationMs: 0 },
      { ...show, durationMs: NaN }, { ...show, type: 'close' },
      { ...show, type: 'close', targetId: 'a', durationMs: 5 }]) {
      expect(validateOgrafEvent(event, 'm1')).toBeNull();
    }
  });
  it('roundtrips transitions on the match timeline', async () => {
    const files = new Map<string, string>();
    const storage = { async readFileIfExists(key: string) { return files.get(key) ?? null; }, async uploadBuffer(key: string, body: string) { files.set(key, body); } };
    const events = ['pause', 'timeout', 'resume', 'first-frame', 'final'].map ( (type, i) => ({ version: 1, id: `e${i}`, matchId: 'm1', cameraId: 'cam1', matchTimeMs: i * 1000, type, ...(type === 'final' ? { reason: 'confirmed' } : {}) }));
    for (const event of [...events].reverse()) await appendOgrafEvent(storage, 'film', 'm1', event);
    await appendOgrafEvent(storage, 'film', 'm1', events[0]);
    expect(await readOgrafHistory(storage, 'film', 'm1')).toEqual(events);
    expect(validateOgrafEvent({ ...events[4], reason: undefined }, 'm1')).toBeNull();
    expect(validateOgrafEvent({ ...events[4], reason: 'dropout' }, 'm1')).toBeNull();
    expect(validateOgrafEvent({ ...events[0], reason: 'confirmed' }, 'm1')).toBeNull();
  });

});
