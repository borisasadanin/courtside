// Types for replay-film.js, for the API's tests that run it.

import type { Fragment } from "./replay-sponsor-rules.js";

export const MAX_PLAY_STEP_S: number;

export interface FilmFragment extends Fragment { file: string; recording: string }
export interface Film { home: string; frags: FilmFragment[] }
export interface GapInfo { before: string; recording?: string; seconds: number; startedAt?: string }
export interface GapSpan { start: number; seconds: number }
export interface ClipInfo { streamId: string; createdAt: string; pressedAt?: string; startSegment?: string }
export interface FilmInfo { id: string; recordingIds?: string[] }

export function fileName(uri: string): string;
export function recordingOf(uri: string | undefined): string | null;
export function recordingIdsOf(vod: FilmInfo | null | undefined): string[];
export function filmsByRecording<T extends FilmInfo>(vods: T[]): Map<string, T>;
export function filmFragments(frags: Fragment[], first?: string | null): Film;
export function clipTime(clip: ClipInfo): string;
export function byClipTime(a: ClipInfo, b: ClipInfo): number;
export function clipStart(clip: ClipInfo, film: Film): number | null;
export function gapSpans(frags: Fragment[], gaps: GapInfo[] | undefined, first?: string | null): GapSpan[];
export function aboutHowLong(seconds: number): string;
export function gapText(seconds: number): string;
export function passed<T extends { start: number }>(
  points: T[],
  from: number | null,
  to: number,
  opts?: { seeking?: boolean },
): T | null;
