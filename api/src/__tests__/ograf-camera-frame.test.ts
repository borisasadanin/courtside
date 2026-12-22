import { describe, expect, it } from 'vitest';
import { hasSafeVideoFrame } from '../routes/ograf-camera-routes.js';
import type { SegmentScoreboard } from '../scoreboard.js';

const frame: SegmentScoreboard = { file: 'segment.ts', last: 2, matchAnchors: [[2, 10000]], changes: [[0, 'synced', true], [0, 'own', 0], [0, 'opponent', 0]] };
describe('camera command video frame', () => {
  it('accepts zero scores and bounded video delay', () => {
    expect(hasSafeVideoFrame(frame, 13000, 5000)).toBe(true);
    expect(hasSafeVideoFrame(frame, 20001, 5000)).toBe(false);
    expect(hasSafeVideoFrame(frame, 5000, 5000)).toBe(false);
  });
  it('rejects missing, stale or unsynchronised anchors and incomplete scores', () => {
    expect(hasSafeVideoFrame(undefined, 10000, 5000)).toBe(false);
    expect(hasSafeVideoFrame({ ...frame, matchAnchors: [[1, 10000]] }, 10000, 5000)).toBe(false);
    expect(hasSafeVideoFrame({ ...frame, matchAnchors: [[2, null]] }, 10000, 5000)).toBe(false);
    expect(hasSafeVideoFrame({ ...frame, changes: [[0, 'synced', true], [0, 'own', 0]] }, 10000, 5000)).toBe(false);
  });
});
