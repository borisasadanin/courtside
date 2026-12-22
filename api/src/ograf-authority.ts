/** Persistent first-camera assignment. Pi identity is a claim, not proof of contact. */
export interface OgrafAuthority { matchId: string; cameraId: string; piId: string; timebaseId?: string; originSampleTimeMs?: number }
interface Storage {
  readFileIfExists(key: string): Promise<string | null>;
  uploadBuffer(key: string, body: string, contentType: string): Promise<void>;
}

export function ografAuthorityKey(matchId: string): string {
  return `config/ograf-authority/${encodeURIComponent(matchId)}.json`;
}

export class OgrafAuthorityStore {
  private pending = new Map<string, Promise<unknown>>();
  constructor(private storage: Storage) {}
  async claim(matchId: string, cameraId: string, piId: string, anchor?: { timebaseId: string; originSampleTimeMs: number }): Promise<OgrafAuthority> {
    const previous = this.pending.get(matchId) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(async () => {
      const key = ografAuthorityKey(matchId);
      const raw = await this.storage.readFileIfExists(key);
      if (raw !== null) {
        const saved: OgrafAuthority = JSON.parse(raw);
        if (saved.matchId !== matchId || !saved.cameraId || !saved.piId) throw new Error('Invalid authority record');
        return saved;
      }
      const saved = { matchId, cameraId, piId, ...anchor };
      await this.storage.uploadBuffer(key, JSON.stringify(saved), 'application/json');
      return saved;
    });
    this.pending.set(matchId, next);
    try { return await next; } finally { if (this.pending.get(matchId) === next) this.pending.delete(matchId); }
  }
}
