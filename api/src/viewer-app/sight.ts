/** Who sees also what is private: the admin and the paired cameras. */
import { config } from "../config.js";
import { isAdminViewerToken, isValidAdminToken } from "../auth.js";
import { devices } from "../state.js";
import { hiddenFromPublic, NOTHING, type Hidden } from "./privacy.js";

type RequestLike = { headers: Record<string, string | string[] | undefined> };

export async function seesPrivate({ headers }: RequestLike): Promise<boolean> {
  if (config.API_KEY && headers["x-api-key"] === config.API_KEY) return true;
  const admin = headers["x-admin-token"];
  if (typeof admin === "string" && isValidAdminToken(admin)) return true;
  const auth = headers.authorization;
  if (typeof auth === "string" && auth.startsWith("Bearer ")) {
    const token = auth.slice(7);
    if (isValidAdminToken(token) || isAdminViewerToken(token)) return true;
  }
  const device = headers["x-device-token"];
  return typeof device === "string" && !!device && !!(await devices.verify(device));
}

/** What to leave out of the answer to this request. */
export async function hiddenFrom(request: RequestLike, opts?: { pieces?: boolean }): Promise<Hidden> {
  const hidden = await hiddenFromPublic(opts);
  return hidden.any && (await seesPrivate(request)) ? NOTHING : hidden;
}
