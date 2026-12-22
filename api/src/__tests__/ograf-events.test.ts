import { describe, expect, it } from 'vitest';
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
});
