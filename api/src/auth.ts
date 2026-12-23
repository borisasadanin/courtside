/**
 * Token stores, token creation/validation, and auth middleware.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { config, mutableConfig } from "./config.js";
import { devices, guestSpaces } from "./state.js";
import { deleteAfter, type GuestSpace } from "./guest-spaces.js";

// --- Session tokens ---
//
// Signed rather than remembered, so a session outlives a restart: an update
// or a redeploy must not quietly log out every viewer and the admin, leaving
// an admin view whose saves all fail. The PIN is part of the signing key, so
// changing a PIN still ends every session made with the old one.

type Role = "viewer" | "admin";

function sign(payload: string, role: Role): string {
  const pin = role === "admin" ? mutableConfig.ADMIN_PIN : mutableConfig.VIEWER_PIN;
  return createHmac("sha256", `${config.API_KEY}\0${pin}`).update(payload).digest("base64url");
}

/** role.expiresAt.nonce.signature */
function createToken(role: Role, ttlMs: number): string {
  const payload = `${role}.${Date.now() + ttlMs}.${randomBytes(9).toString("base64url")}`;
  return `${payload}.${sign(payload, role)}`;
}

function isValidToken(token: string, role: Role): boolean {
  const [r, expText, nonce, sig, ...rest] = token.split(".");
  if (r !== role || !nonce || !sig || rest.length) return false;
  const exp = Number(expText);
  if (!Number.isSafeInteger(exp) || Date.now() > exp) return false;
  const expected = Buffer.from(sign(`${r}.${expText}.${nonce}`, role));
  const given = Buffer.from(sig);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export function createViewerToken(): string {
  return createToken("viewer", config.VIEWER_TOKEN_TTL_MS);
}

/**
 * The viewer token the admin is given at login. The website sends only that
 * one for lists and video, and the admin is to see what is private too
 * (viewer-app/sight.ts). A viewer token like any other, but for a mark in its
 * nonce that ends with the admin session and with the admin PIN.
 */
export function createAdminViewerToken(): string {
  const exp = Date.now() + config.VIEWER_TOKEN_TTL_MS;
  const nonce = randomBytes(9).toString("base64url");
  const payload = `viewer.${exp}.${nonce}${adminMark(exp, nonce)}`;
  return `${payload}.${sign(payload, "viewer")}`;
}

function adminMark(exp: number, nonce: string): string {
  return createHmac("sha256", `${config.API_KEY}\0${mutableConfig.ADMIN_PIN}\0admin-viewer`).update(`${exp}.${nonce}`).digest("base64url").slice(0, 32);
}

export function isAdminViewerToken(token: string): boolean {
  if (!isValidViewerToken(token)) return false;
  const [, expText, nonce] = token.split(".");
  const exp = Number(expText);
  if (nonce.length !== 44 || Date.now() > exp - config.VIEWER_TOKEN_TTL_MS + config.ADMIN_TOKEN_TTL_MS) return false;
  return timingSafeEqual(Buffer.from(nonce.slice(12)), Buffer.from(adminMark(exp, nonce.slice(0, 12))));
}

export function createAdminToken(): string {
  return createToken("admin", config.ADMIN_TOKEN_TTL_MS);
}

export function isValidViewerToken(token: string): boolean {
  return isValidToken(token, "viewer");
}

export function isValidAdminToken(token: string): boolean {
  return isValidToken(token, "admin");
}

// --- Guest tokens (#51) ---
//
// A guest reaches one guest space and nothing else.  The token names that
// space and is signed with a key that includes the space's current code, so
// giving the space a new code ends every session made with the old one.  The
// role is part of the token and of the key, so a guest token is never a viewer
// or admin token (isValidToken checks the role first), and neither of those is
// ever a guest token.

/** How long a guest session lasts at most; never past the space's deletion. */
const GUEST_TOKEN_TTL_MS = 14 * 24 * 60 * 60 * 1000;

function signGuest(payload: string, space: Pick<GuestSpace, "id" | "code">): string {
  return createHmac("sha256", `${config.API_KEY}\0guest\0${space.id}\0${space.code}`)
    .update(payload)
    .digest("base64url");
}

/** guest.spaceId.expiresAt.nonce.signature */
export function createGuestToken(space: GuestSpace, now = Date.now()): { token: string; expiresAt: number } {
  const expiresAt = Math.min(now + GUEST_TOKEN_TTL_MS, deleteAfter(space).getTime());
  const payload = `guest.${space.id}.${expiresAt}.${randomBytes(9).toString("base64url")}`;
  return { token: `${payload}.${signGuest(payload, space)}`, expiresAt };
}

/** The space a guest token claims, before it is checked. */
export function guestTokenSpaceId(token: string): string | null {
  const [role, spaceId] = token.split(".");
  return role === "guest" && spaceId ? spaceId : null;
}

/** Whether a guest token is valid for this space, as the space is now. */
export function isValidGuestToken(token: string, space: GuestSpace): boolean {
  const [role, spaceId, expText, nonce, sig, ...rest] = token.split(".");
  if (role !== "guest" || spaceId !== space.id || !nonce || !sig || rest.length) return false;
  const exp = Number(expText);
  if (!Number.isSafeInteger(exp) || Date.now() > exp) return false;
  if (Date.now() > deleteAfter(space).getTime()) return false;
  const expected = Buffer.from(signGuest(`${role}.${spaceId}.${expText}.${nonce}`, space));
  const given = Buffer.from(sig);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

type GuestRequestLike = RequestLike & { query?: unknown };

/**
 * The guest space a request may see, or null after answering 401.
 *
 * Only a guest token counts: not the API key, not a viewer or admin token.
 * The token comes as "Authorization: Bearer", like a viewer's.  `allowQuery`
 * also takes it as ?token= — only for a plain download link, which cannot
 * carry a header.
 */
export async function requireGuestAuth(
  request: GuestRequestLike,
  reply: ReplyLike,
  opts: { allowQuery?: boolean } = {},
): Promise<GuestSpace | null> {
  let token = "";
  const auth = request.headers.authorization;
  if (typeof auth === "string" && auth.startsWith("Bearer ")) token = auth.slice(7);
  if (!token && opts.allowQuery) {
    const q = (request.query ?? {}) as Record<string, unknown>;
    if (typeof q.token === "string") token = q.token;
  }

  const spaceId = token ? guestTokenSpaceId(token) : null;
  const space = spaceId ? await guestSpaces.get(spaceId) : undefined;
  if (space && isValidGuestToken(token, space)) return space;

  reply.code(401).send({ error: "guest_auth", message: "Logga in med koden igen." });
  return null;
}

// --- Auth middleware ---

type RequestLike = { headers: Record<string, string | string[] | undefined> };
type ReplyLike = { code: (n: number) => { send: (o: unknown) => void } };

export function requireApiKey(request: RequestLike, reply: ReplyLike): boolean {
  const key = request.headers["x-api-key"];
  if (!config.API_KEY || key !== config.API_KEY) {
    reply.code(401).send({ error: "Invalid or missing API key" });
    return false;
  }
  return true;
}

/**
 * Permission to broadcast: a paired camera's own token, or the installation's
 * API key.
 *
 * Cameras authenticate with a device token so one can be revoked without
 * touching the others, and so the app does not need the key compiled in. The
 * API key still works, for scripts and for an installation that has not paired
 * anything yet.
 */
export async function requireBroadcasterAuth(
  request: RequestLike,
  reply: ReplyLike
): Promise<boolean> {
  const key = request.headers["x-api-key"];
  if (config.API_KEY && key === config.API_KEY) return true;

  const header = request.headers["x-device-token"];
  const token = typeof header === "string" ? header : "";
  if (token) {
    const device = await devices.verify(token);
    if (device) {
      const version = request.headers["x-courtside-app-version"];
      void devices.touch(device, typeof version === "string" ? version : undefined);
      return true;
    }
  }

  reply.code(401).send({
    error: "not_paired",
    message: "Kameran är inte parad med den här installationen.",
  });
  return false;
}

/**
 * Who a broadcaster request comes from: "device:<id>" for a paired camera,
 * "api-key" for the installation's key. Use after requireBroadcasterAuth.
 */
export async function broadcasterOf(request: RequestLike): Promise<string> {
  const key = request.headers["x-api-key"];
  if (config.API_KEY && key === config.API_KEY) return "api-key";
  const header = request.headers["x-device-token"];
  const device = typeof header === "string" && header ? await devices.verify(header) : null;
  return device ? `device:${device.id}` : "unknown";
}

/**
 * Viewer access, or a paired camera. The camera shows its own viewer count, and
 * it should not need the viewer PIN for that.
 */
export async function requireViewerOrBroadcasterAuth(
  request: RequestLike,
  reply: ReplyLike
): Promise<boolean> {
  const header = request.headers["x-device-token"];
  if (typeof header === "string" && header && (await devices.verify(header))) return true;
  return requireViewerAuth(request, reply);
}

/** Check API key OR valid viewer token. Returns true if authorized. */
export function requireViewerAuth(request: RequestLike, reply: ReplyLike): boolean {
  // No PIN configured -> open access
  if (!mutableConfig.VIEWER_PIN) return true;

  // API key always works (for the iOS app)
  const key = request.headers["x-api-key"];
  if (config.API_KEY && key === config.API_KEY) return true;

  // Check viewer token from Authorization header
  const auth = request.headers.authorization;
  if (typeof auth === "string" && auth.startsWith("Bearer ")) {
    const token = auth.slice(7);
    if (isValidViewerToken(token)) return true;
  }

  reply.code(401).send({ error: "Åtkomst nekad. Ange kod för att titta." });
  return false;
}

/** Check admin token from X-Admin-Token header. Returns true if authorized. */
export function requireAdminAuth(request: RequestLike, reply: ReplyLike): boolean {
  const token = request.headers["x-admin-token"];
  if (typeof token === "string" && isValidAdminToken(token)) return true;

  // API key also works as admin
  const key = request.headers["x-api-key"];
  if (config.API_KEY && key === config.API_KEY) return true;

  reply.code(401).send({ error: "Admin-åtkomst krävs" });
  return false;
}
