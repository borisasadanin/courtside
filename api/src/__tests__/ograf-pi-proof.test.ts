import { generateKeyPairSync, sign } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OgrafPiProof } from '../ograf-pi-proof.js';

afterEach(() => { delete process.env.OGRAF_PI_PUBLIC_KEYS; vi.useRealTimers(); });
describe('Pi proof', () => {
  it('requires a provisioned key and consumes a bound signed challenge once', () => {
    const proof = new OgrafPiProof();
    expect(proof.issue('match', 'camera', 'pi')).toBeNull();
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    process.env.OGRAF_PI_PUBLIC_KEYS = JSON.stringify({ pi: publicKey.export({ type: 'spki', format: 'pem' }) });
    const nonce = proof.issue('match', 'camera', 'pi')!;
    const bytes = Buffer.from(JSON.stringify({ version: 1, nonce, deviceId: 'pi' }));
    const payload = bytes.toString('base64');
    const signature = sign(null, bytes, privateKey).toString('base64');
    expect(proof.consume('other', 'camera', 'pi', nonce, payload, signature)).toBe(false);
    expect(proof.consume('match', 'camera', 'pi', nonce, payload, signature)).toBe(true);
    expect(proof.consume('match', 'camera', 'pi', nonce, payload, signature)).toBe(false);
  });
  it('rejects modified and expired responses', () => {
    vi.useFakeTimers();
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    process.env.OGRAF_PI_PUBLIC_KEYS = JSON.stringify({ pi: publicKey.export({ type: 'spki', format: 'pem' }) });
    const proof = new OgrafPiProof();
    const nonce = proof.issue('match', 'camera', 'pi')!;
    const bytes = Buffer.from(JSON.stringify({ version: 1, nonce, deviceId: 'pi' }));
    const signature = sign(null, bytes, privateKey).toString('base64');
    expect(proof.consume('match', 'camera', 'pi', nonce, Buffer.from('{}').toString('base64'), signature)).toBe(false);
    const next = proof.issue('match', 'camera', 'pi')!;
    vi.advanceTimersByTime(60000);
    expect(proof.consume('match', 'camera', 'pi', next, bytes.toString('base64'), signature)).toBe(false);
  });
});
