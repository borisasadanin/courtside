// Types for not-live.js, for the API's tests that run it.

export interface MatchInfo { date: string; time?: string; status: string; notLive?: boolean; recordingIds?: string[] }

export const NOT_LIVE_TEXT: string;
export function comesLater(match: MatchInfo | null | undefined): boolean;
export function awaitingReplay(match: MatchInfo | null | undefined, at?: Date): boolean;
