import { describe, it, expect } from 'vitest';
// @ts-expect-error Synthetic contract is intentionally independent of the pending API mapping.
import { cameraGraphicAt, liveGraphicDeadline } from '../../../web/modules/ograf-camera-playback.js';

const matchId = 'm';
const readings = [{ matchId, timeMs: 0, own: 0, opponent: 0, synced: true, clock: { hundredths: 0, seconds: false } }];
const commands = [{ version: 1, matchId, id: 'a', cameraId: 'c', matchTimeMs: 0, type: 'show-panel', durationMs: 10000 }];
const event = (type: string, timeMs: number) => ({ matchId, type, timeMs });
const at = (timeMs: number, events: ReturnType<typeof event>[] = []) => cameraGraphicAt({ matchId, timeMs, readings, commands, events });

describe('camera playback', () => {
  it('gives advertising precedence and interrupts manual graphics permanently', () => {
    const events = [event('pause', 1000), event('ad-start', 2000), event('ad-end', 3000), event('resume', 4000), event('first-frame', 5000)];
    expect(at(1000, events)).toEqual({ type: 'pause', score: { own: 0, opponent: 0 } });
    expect(at(2500, events)).toBeNull();
    expect(at(3500, events)?.type).toBe('pause');
    expect(at(6000, events)).toBeNull();
  });
  it('does not restore a manual graphic after advertising alone interrupts it', () => {
    const events = [event('ad-start', 2000), event('ad-end', 3000)];
    expect(at(1500, events)?.type).toBe('panel');
    expect(at(2500, events)).toBeNull();
    expect(at(3500, events)?.type).not.toBe('panel');
  });
  it('requires confirmed final and uses the last safe scores at that time', () => {
    expect(at(1000, [event('final', 1000)])).toEqual({ type: 'final', score: { own: 0, opponent: 0 } });
    expect(at(11000, [event('final', 1000)])).toBeNull();
    expect(cameraGraphicAt({ matchId, timeMs: 1, readings: [], events: [event('final', 1)] })).toBeNull();
  });
  it('expires frozen live graphics without restarting; replay remains time based', () => {
    const first = liveGraphicDeadline(null, commands[0], 2000, 100);
    expect(first.visible).toBe(true);
    const expired = liveGraphicDeadline(first.state, commands[0], 2000, 8100);
    expect(expired.visible).toBe(false);
    expect(liveGraphicDeadline(expired.state, commands[0], 2000, 8200).visible).toBe(false);
    expect(at(2000)?.type).toBe('panel');
    expect(at(10000)).toBeNull();
  });
});
