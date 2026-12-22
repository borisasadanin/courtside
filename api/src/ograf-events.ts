/** Version 1 camera graphics events use the shared match timeline, not receipt time. */
export type OgrafEvent = {
  version: 1;
  id: string;
  matchId: string;
  cameraId: string;
  matchTimeMs: number;
} & (
  | { type: 'show-panel' | 'show-scoreboard'; durationMs?: number }
  | { type: 'close'; targetId: string }
  | { type: 'pause' | 'timeout' | 'resume' | 'first-frame'; durationMs?: never }
  | { type: 'final'; reason: 'confirmed'; durationMs?: never }
);

/** Returns a validated event, or null when it does not conform to the contract. */
export function validateOgrafEvent(value: unknown, expectedMatchId: string): OgrafEvent | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const e = value as Record<string, unknown>;
  const identity = (v: unknown): v is string => typeof v === 'string' && v.length <= 128 && v.trim().length > 0;
  if (e.version !== 1 || !identity(e.id) || !identity(e.matchId) ||
      e.matchId !== expectedMatchId || !identity(e.cameraId) ||
      typeof e.matchTimeMs !== 'number' || !Number.isSafeInteger(e.matchTimeMs) || e.matchTimeMs < 0) return null;
  const common = { version: 1 as const, id: e.id, matchId: e.matchId, cameraId: e.cameraId, matchTimeMs: e.matchTimeMs };
  if (e.type === 'final') {
    if (e.reason !== 'confirmed' || e.targetId !== undefined || e.durationMs !== undefined) return null;
    return { ...common, type: e.type, reason: e.reason };
  }
  if (e.type === 'pause' || e.type === 'timeout' || e.type === 'resume' || e.type === 'first-frame') {
    if (e.reason !== undefined || e.targetId !== undefined || e.durationMs !== undefined) return null;
    return { ...common, type: e.type };
  }
  if (e.type === 'close') {
    if (e.reason !== undefined || !identity(e.targetId) || e.durationMs !== undefined) return null;
    return { ...common, type: e.type, targetId: e.targetId };
  }
  if (e.type === 'show-panel' || e.type === 'show-scoreboard') {
    if (e.reason !== undefined || e.targetId !== undefined || (e.durationMs !== undefined &&
        (typeof e.durationMs !== 'number' || !Number.isSafeInteger(e.durationMs) || e.durationMs <= 0 || e.durationMs > 300_000))) return null;
    return { ...common, type: e.type, ...(e.durationMs !== undefined && { durationMs: e.durationMs }) };
  }
  return null;
}
