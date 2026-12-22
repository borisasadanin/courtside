import { createPublicKey, randomBytes, verify } from 'node:crypto';

/** Public keys are provisioned as a JSON object mapping device IDs to PEM SPKI keys. */
export class OgrafPiProof {
  private challenges = new Map<string, { matchId: string; cameraId: string; piId: string; expires: number }>();

  issue(matchId: string, cameraId: string, piId: string): string | null {
    if (!this.key(piId)) return null;
    const now = Date.now();
    for (const [nonce, challenge] of this.challenges) if (challenge.expires <= now) this.challenges.delete(nonce);
    if (this.challenges.size >= 10000) return null;
    const nonce = randomBytes(16).toString('base64');
    this.challenges.set(nonce, { matchId, cameraId, piId, expires: now + 60000 });
    return nonce;
  }

  consume(matchId: string, cameraId: string, piId: string, nonce: unknown, payload: unknown, signature: unknown): boolean {
    return this.verified(matchId, cameraId, piId, nonce, payload, signature) !== null;
  }

  verified(matchId: string, cameraId: string, piId: string, nonce: unknown, payload: unknown, signature: unknown): Record<string, unknown> | null {
    if (typeof nonce !== 'string') return null;
    const challenge = this.challenges.get(nonce);
    if (!challenge || challenge.matchId !== matchId || challenge.cameraId !== cameraId || challenge.piId !== piId) return null;
    this.challenges.delete(nonce);
    if (challenge.expires <= Date.now() || typeof payload !== 'string' || typeof signature !== 'string' || payload.length > 16384 || signature.length > 256) return null;
    try {
      const bytes = Buffer.from(payload, 'base64');
      const sig = Buffer.from(signature, 'base64');
      if (bytes.toString('base64') !== payload || sig.toString('base64') !== signature || sig.length !== 64) return null;
      const data = JSON.parse(bytes.toString('utf8'));
      const key = this.key(piId);
      return key && data.version === 1 && data.nonce === nonce && data.deviceId === piId && verify(null, bytes, key, sig) ? data : null;
    } catch { return null; }
  }

  private key(piId: string) {
    try {
      const keys = JSON.parse(process.env.OGRAF_PI_PUBLIC_KEYS || '{}');
      if (!Object.hasOwn(keys, piId) || typeof keys[piId] !== 'string') return null;
      const key = createPublicKey(keys[piId]);
      return key.asymmetricKeyType === 'ed25519' ? key : null;
    } catch { return null; }
  }
}
