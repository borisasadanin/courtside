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
);

/** Returns a validated event, or null when it does not conform to the contract. */
export function validateOgrafEvent(value: unknown, expectedMatchId: string): OgrafEvent | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const e = value as Record<string, unknown>;
  const identity = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
  if (e.version !== 1 || !identity(e.id) || !identity(e.matchId) ||
      e.matchId !== expectedMatchId || !identity(e.cameraId) ||
      typeof e.matchTimeMs !== 'number' || !Number.isFinite(e.matchTimeMs) || e.matchTimeMs < 0) return null;
  if (e.type === 'close') {
    if (!identity(e.targetId) || e.durationMs !== undefined) return null;
  } else if (e.type === 'show-panel' || e.type === 'show-scoreboard') {
    if (e.targetId !== undefined || (e.durationMs !== undefined &&
        (typeof e.durationMs !== 'number' || !Number.isFinite(e.durationMs) || e.durationMs <= 0))) return null;
  } else return null;
  return e as OgrafEvent;
}
