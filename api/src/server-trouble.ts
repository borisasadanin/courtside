/**
 * Telling the server's trouble from a broken file (#289). ffmpeg ends much the
 * same way when the disk is full as when the video is damaged, but the first is
 * over in a while and the second never is. Taken for the second, a recording
 * that exists only on a phone would be given up.
 */
import { setPriority } from "node:os";
import { statfs } from "node:fs/promises";
import type { ChildProcess } from "node:child_process";

/** What the system says when it, and not the file, is the problem. Not "Input/output error": ffmpeg says that of damaged files too. */
const SAYS = [
  "No space left on device", "Disk quota exceeded", "Read-only file system",
  "Cannot allocate memory", "Out of memory", "out of memory", "malloc of size", "Resource temporarily unavailable",
  "Too many open files", "Permission denied", "Exiting normally, received signal", "Immediate exit requested",
  "pthread_create", "EAGAIN", "ENOMEM", "ENOSPC", "EMFILE",
];
const CODES = new Set(["ENOSPC", "EDQUOT", "EROFS", "EIO", "ENOMEM", "EAGAIN", "EMFILE", "ENFILE", "EACCES", "ETXTBSY", "EPERM"]);

/** Whether what ffmpeg wrote to stderr is about the server. */
export function saysServerTrouble(stderr: string): boolean {
  return SAYS.some((s) => stderr.includes(s));
}

/** Whether a failed command (execFile's error) says nothing about its input: killed, never started, or no room for it. */
export function isServerTrouble(err: unknown): boolean {
  const e = err as { code?: unknown; killed?: unknown; signal?: unknown; stderr?: unknown; message?: unknown } | null;
  if (!e) return false;
  if (e.killed === true || (typeof e.signal === "string" && e.signal)) return true;
  // 128 and up is a shell's or a container's way of saying "by a signal"; 255 is how ffmpeg itself says most things.
  if (typeof e.code === "number" && e.code > 128 && e.code < 160) return true;
  if (typeof e.code === "string" && CODES.has(e.code)) return true;
  return saysServerTrouble(`${typeof e.stderr === "string" ? e.stderr : ""}\n${typeof e.message === "string" ? e.message : ""}`);
}

/** Less room than this, and nothing that went wrong there is believed. */
const ROOM_BYTES = 32 * 1024 * 1024;

/** Whether the disk had room for `bytes` more, with a margin. True when it cannot be told. */
export async function hasRoom(dir: string, bytes: number): Promise<boolean> {
  try {
    const { bavail, bsize } = await statfs(dir);
    return Number(bavail) * Number(bsize) >= bytes + ROOM_BYTES;
  } catch {
    return true;
  }
}

/** A live match must not notice: let everything else go first. */
export function giveWay(child: ChildProcess): void {
  if (!child.pid) return;
  try { setPriority(child.pid, 19); } catch { /* not allowed here: run at normal priority */ }
}
