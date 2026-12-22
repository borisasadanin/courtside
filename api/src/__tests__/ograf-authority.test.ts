import { describe, expect, it } from 'vitest';
import { OgrafAuthorityStore } from '../ograf-authority.js';

describe('OGraf authority', () => {
  it('keeps the first simultaneous claim across store restarts and separates matches', async () => {
    const data = new Map<string, string>();
    const storage = {
      async readFileIfExists(key: string) { return data.get(key) ?? null; },
      async uploadBuffer(key: string, body: string) { data.set(key, body); },
    };
    const store = new OgrafAuthorityStore(storage);
    const [first, second] = await Promise.all([store.claim('match', 'camera1', 'pi1'), store.claim('match', 'camera2', 'pi1')]);
    expect(second).toEqual(first);
    expect(first.cameraId).toBe('camera1');
    expect(await new OgrafAuthorityStore(storage).claim('match', 'camera2', 'pi2')).toEqual(first);
    expect((await store.claim('next', 'camera2', 'pi2')).cameraId).toBe('camera2');
  });
  it('persists one Pi time anchor for two cameras', async () => {
    const data = new Map<string, string>();
    const storage = {
      async readFileIfExists(key: string) { return data.get(key) ?? null; },
      async uploadBuffer(key: string, body: string) { data.set(key, body); },
    };
    const store = new OgrafAuthorityStore(storage);
    const first = await store.claim('match', 'one', 'pi', { timebaseId: 'boot', originSampleTimeMs: 1000 });
    const second = await store.claim('match', 'two', 'pi', { timebaseId: 'boot', originSampleTimeMs: 5000 });
    expect(second).toEqual(first);
    expect(second.originSampleTimeMs).toBe(1000);
  });
  it('does not assign when storage cannot be read', async () => {
    const store = new OgrafAuthorityStore({ async readFileIfExists() { throw new Error('offline'); }, async uploadBuffer() { throw new Error('unexpected'); } });
    await expect(store.claim('match', 'camera', 'pi')).rejects.toThrow('offline');
  });
});
