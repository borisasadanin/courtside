// Types for upload-status.js, for the API's tests that run it.

export interface UploadInfo {
  recordingId?: string;
  state: string;
  mode?: string;
  cameraName?: string;
  receivedBytes?: number;
  totalBytes?: number;
  updatedAt?: string;
  error?: string | null;
}
export interface UploadStatus {
  tone: "wait" | "work" | "done" | "error";
  text: string;
  detail: string;
  percent: number | null;
  stuck: boolean;
}

export function uploadStatus(rec: UploadInfo, now?: number): UploadStatus;
export function uploadsSummary(recordings: UploadInfo[]): string;
export function byUrgency(a: UploadInfo, b: UploadInfo): number;
