/**
 * What a private broadcast is called at Restreamer.
 *
 * A stream's id is known to more than those invited, so a private broadcast
 * gets names of its own that have nothing to do with it. The camera is told the
 * one it sends to. The one the picture is read from never leaves the server,
 * and neither tells the other.
 */
import crypto from "node:crypto";

export interface SecretNames {
  /** What the camera sends to. */
  input: string;
  /** What the names of the picture are made from. */
  output: string;
}

export function newSecretNames(): SecretNames {
  return { input: crypto.randomBytes(16).toString("hex"), output: crypto.randomBytes(16).toString("hex") };
}

/** What the camera's RTMP channel is called. */
export function inputName(streamId: string, secret?: SecretNames): string {
  return secret?.input ?? streamId;
}

/** What a part's playlist is called. A private one shares nothing with the part before. */
export function outputName(streamId: string, part: number, secret?: SecretNames): string {
  if (secret) return crypto.createHmac("sha256", secret.output).update(`part ${part}`).digest("hex").slice(0, 32);
  return part > 1 ? `${streamId}_p${part}` : streamId;
}
