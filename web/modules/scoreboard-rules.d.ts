export const SILENT_AFTER_S: number;
export interface Fragment { start: number; duration: number; uri: string }
export interface SegmentRecord { file: string; last: number; changes: unknown[][]; matchAnchors?: [number, number | null][] }
export interface ShownClock { hundredths: number; seconds: boolean }
export interface ShownScoreboard { own: number | null; opponent: number | null; period: number | null; clock: ShownClock | null }
export function segmentKey(uri: unknown): string;
export function scoreboardAt(frags: Fragment[], records: Map<string, SegmentRecord>, time: number): ShownScoreboard | null;
export function matchTimeAt(frags: Fragment[], records: Map<string, SegmentRecord>, time: number): number | null;
export function clockText(clock: ShownClock): string;
export function spokenScoreboard(shown: ShownScoreboard, teams: { own: string; opponent: string }): string;
export function resultCards(frags: Fragment[], records: Map<string, SegmentRecord>, manual: Set<string>, automatic: boolean): (time: number, shown: ShownScoreboard | null) => boolean;
export interface ManualCardEvent { version: 1; id: string; matchId: string; type: 'show-panel' | 'show-scoreboard' | 'close'; matchTimeMs: number; durationMs?: number; targetId?: string }
export function manualCardAt(events: ManualCardEvent[], matchId: string, timeMs: number, interruptions?: number[]): ManualCardEvent | null;
export interface CameraReading { matchId: string; timeMs: number; own: number | null; opponent: number | null; period?: number | null; clock: ShownClock | null; synced: boolean }
export function cameraScoreboardAt(readings: CameraReading[], matchId: string, timeMs: number): { shown: ShownScoreboard | null; safeScore: { own: number; opponent: number } | null };

export function pauseTimeAt(frags: Fragment[], records: Map<string, SegmentRecord>, time: number, events: { matchId: string; type: string; timeMs: number }[], matchId: string): number | null;
