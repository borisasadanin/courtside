/**
 * The viewer app's keys: invitations, grants, leaders and opaque ids. All are
 * derived from the installation's own key, so storage alone opens nothing.
 */
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { config } from "../config.js";
import { CODE_ALPHABET, normaliseGuestCode } from "../guest-spaces.js";
import type { Leader } from "./store.js";

function mac(purpose: string, ...parts: string[]): string {
  return createHmac("sha256", config.API_KEY).update([purpose, ...parts].join("\0")).digest("base64url");
}

/** In constant time, whatever the lengths. */
function same(a: string, b: string): boolean {
  const digest = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(digest(a), digest(b));
}

// --- Invitations ---

export const invitationSecret = (id: string) => mac("viewer-invitation", id);

export function isInvitationSecret(id: string, secret: string): boolean {
  return same(secret, invitationSecret(id));
}

export function invitationLink(installationId: string, id: string): string {
  return `${config.SPORTALONG_URL}/i#v1.${installationId}.${id}.${invitationSecret(id)}`;
}

/**
 * What a phone shows after it has joined. It belongs to the invitation, not to
 * the phone: everyone who joins with the same one gets the same, and nothing is
 * noted about them. It names the model, so one given to guests is worth nothing
 * the day accounts are required.
 */
export function grantFor(invitationId: string): string {
  return `g1.guest.${invitationId}.${mac("viewer-grant", "guest", invitationId)}`;
}

/** The invitation a grant belongs to, or null when it is not one of ours. */
export function invitationOf(grant: string): string | null {
  const [version, model, id, signature, ...rest] = grant.split(".");
  if (version !== "g1" || model !== "guest" || !id || !signature || rest.length) return null;
  return same(signature, mac("viewer-grant", model, id)) ? id : null;
}

// --- Opaque ids ---

/** What viewers know a match's broadcast as: the same every time, and nothing can be learnt from it. */
export const broadcastIdOf = (key: string) => mac("viewer-broadcast", key).slice(0, 22);

// --- Leaders ---

const CODE_LENGTH = 10;
const LEADER_TOKEN_MS = 30 * 24 * 60 * 60 * 1000;

export function makeLeaderCode(): string {
  return Array.from({ length: CODE_LENGTH }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("");
}

export const leaderCodeHash = (code: string) => mac("viewer-leader-code", normaliseGuestCode(code));

/** leader.id.expiresAt.nonce.signature — signed over the code too, so it is worth nothing without the leader's record. */
const leaderSignature = (leader: Leader, exp: string, nonce: string) => mac("viewer-leader", leader.id, leader.codeHash, exp, nonce);

export function createLeaderToken(leader: Leader): { token: string; expiresAt: string } {
  const exp = Date.now() + LEADER_TOKEN_MS;
  const nonce = randomBytes(9).toString("base64url");
  return { token: `leader.${leader.id}.${exp}.${nonce}.${leaderSignature(leader, String(exp), nonce)}`, expiresAt: new Date(exp).toISOString() };
}

/** The leader a token belongs to, among those there are now. */
export function leaderOf(token: string, leaders: Leader[]): Leader | null {
  const [role, id, exp, nonce, signature, ...rest] = token.split(".");
  if (role !== "leader" || !nonce || !signature || rest.length) return null;
  const leader = leaders.find((l) => l.id === id);
  if (!leader || !(Number(exp) > Date.now())) return null;
  return same(signature, leaderSignature(leader, exp, nonce)) ? leader : null;
}
