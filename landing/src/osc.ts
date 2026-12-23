/**
 * The OSC calls the installer makes, all with the signed-in user's own token,
 * so everything is created in the club's tenant and none of it in ours.
 *
 * These are the same platform APIs the Terraform provider uses for
 * `deploy/main.tf` — the two ways to install create the same thing.
 */

import {
  Context,
  createInstance,
  getInstance,
  getInstanceHealth,
  removeInstance,
} from "@osaas/client-core";

export const STORAGE_SERVICE = "minio-minio";
export const CONFIG_SERVICE = "eyevinn-app-config-svc";
export const APP_RUNNER = "eyevinn-web-runner";
export const RESTREAMER_SERVICE = "datarhei-restreamer";

export interface Parameter {
  key: string;
  value: string;
  secret?: boolean;
}

export interface App {
  id: string;
  name: string;
  url: string;
  gitUrl: string;
  buildStatus?: string;
  configService?: string;
  /** The branch or tag the app is built from; undefined follows the default branch. */
  sourceRef?: string;
}

export interface NewApp {
  name: string;
  gitUrl: string;
  gitToken?: string;
  sourceRef?: string;
  configService: string;
  configApiKey: string;
}

/** Everything the installer needs from OSC.  Tests replace it with a fake. */
export interface Osc {
  environment: string;
  instanceExists(service: string, name: string): Promise<boolean>;
  createStorage(name: string, password: string): Promise<string>;
  removeInstance(service: string, name: string): Promise<void>;
  /** Address and root password of a club's storage, read back from the instance. */
  storageAccess(name: string): Promise<{ url: string; password: string } | undefined>;
  createParameterStore(name: string): Promise<string>;
  parameterStoreKey(name: string): Promise<string | undefined>;
  removeParameterStore(name: string): Promise<void>;
  writeParameters(store: string, apiKey: string, params: Parameter[]): Promise<void>;
  /** One value, or undefined when there is none. Asks once. */
  readParameter(store: string, apiKey: string, key: string): Promise<string | undefined>;
  listApps(): Promise<App[]>;
  createApp(app: NewApp): Promise<App>;
  getApp(id: string): Promise<App | undefined>;
  /** rebuild recreates the app from scratch, for a first build that failed. */
  restartApp(id: string, rebuild?: boolean): Promise<void>;
  /** Rebuilds the app from another branch or tag, in the background. */
  setSourceRef(id: string, ref: string): Promise<void>;
  removeApp(id: string): Promise<void>;
  /** Whether a platform address (club.apps.osaas.io) is free in every tenant. */
  domainAvailable(domain: string): Promise<boolean>;
  /** Maps a platform address to a My App, beside the one it was given. */
  addDomain(appName: string, domain: string): Promise<void>;
  removeDomain(appName: string, domain: string): Promise<void>;
  /** Every address mapped to each My App, by app name. */
  listDomains(): Promise<Map<string, string[]>>;
  mintToken(name: string, purpose: string): Promise<string>;
  /** Revokes every token whose name starts with prefix, except the one named keep. */
  revokeTokens(prefix: string, keep?: string): Promise<void>;
  tokensLeft(): Promise<number | undefined>;
  plan(): Promise<string | undefined>;
}

/** Pauses before each new try of a call that failed for a passing reason. */
const BACKOFF = [1000, 3000, 8000];

const DEPLOY = (env: string) => `https://deploy.svc.${env}.osaas.io`;
const ACCOUNT = "https://app.osaas.io/api/user/tokens";
const MONEY = "https://money.svc.prod.osaas.io";

export class OscError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
  }
}

export function oscFor(token: string, environment = "prod"): Osc {
  const ctx = new Context({ personalAccessToken: token, environment });
  const pat = { "x-pat-jwt": `Bearer ${token}` };

  // OSC answers 429 or a gateway error now and then, and the network can
  // drop a call.  Those are tried again after a growing pause.  A POST is only
  // retried on 429, where nothing was done: after a gateway error it may have
  // gone through, and trying again could create the thing twice.
  async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
    const path = new URL(url).pathname;
    for (let attempt = 0; ; attempt++) {
      const more = attempt < BACKOFF.length;
      let res: Response;
      try {
        res = await fetch(url, {
          method,
          headers: body === undefined ? pat : { ...pat, "Content-Type": "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
      } catch {
        if (more && method !== "POST") {
          await sleep(BACKOFF[attempt]);
          continue;
        }
        throw new OscError(`${method} ${path} did not answer`, 503);
      }
      const transient = res.status === 429 || (method !== "POST" && [502, 503, 504].includes(res.status));
      if (!res.ok && transient && more) {
        await sleep(BACKOFF[attempt]);
        continue;
      }
      const text = await res.text();
      if (!res.ok) throw new OscError(`${method} ${path} → ${res.status}: ${text.slice(0, 300)}`, res.status);
      return (text ? JSON.parse(text) : undefined) as T;
    }
  }

  const deploy = <T>(method: string, path: string, body?: unknown) =>
    call<T>(method, DEPLOY(environment) + path, body);

  async function instance(service: string, name: string): Promise<Record<string, unknown> | undefined> {
    const sat = await ctx.getServiceAccessToken(service);
    return (await getInstance(ctx, service, name, sat)) ?? undefined;
  }

  /** The instance's address, once it can be looked up and has one. */
  async function address(service: string, name: string): Promise<string | undefined> {
    const url = (await instance(service, name))?.url;
    return typeof url === "string" && url ? url : undefined;
  }

  /**
   * Waits until a just-created instance is up and returns its address.
   *
   * Right after it is created, OSC's lookup by name flickers: the instance
   * shows up, answers 404 the next time, and can lack an address for a while.
   * waitForInstanceReady in @osaas/client-core throws on the first 404 (alanif,
   * 2026-11-17), so every miss here counts as "not yet" until the deadline.
   */
  function ready(service: string, name: string): Promise<string> {
    return until(async () => {
      const url = await address(service, name);
      if (!url) return undefined;
      const sat = await ctx.getServiceAccessToken(service);
      return (await getInstanceHealth(ctx, service, name, sat)) === "running" ? url : undefined;
    }, () => new OscError(`${service} ${name} was created but never came up`), 300_000);
  }

  // A store that was just created answers 404 or a gateway error until its
  // routes are up, and the parameter API sits behind it.  Retry those.
  async function configCall(url: string, init: RequestInit): Promise<Response> {
    const deadline = Date.now() + 120_000;
    for (;;) {
      let res: Response | undefined;
      try {
        res = await fetch(url, init);
        if (res.ok || ![404, 502, 503, 504].includes(res.status)) return res;
      } catch {
        // Not reachable yet.
      }
      if (Date.now() > deadline) {
        if (res) return res;
        throw new OscError(`Parameter store at ${new URL(url).host} did not answer`);
      }
      await sleep(3000);
    }
  }

  function toApp(a: Record<string, unknown>): App {
    return {
      id: String(a.id ?? a.name),
      name: String(a.name),
      url: String(a.url ?? ""),
      gitUrl: String(a.gitUrl || a.gitHubUrl || "").split("#")[0],
      buildStatus: a.buildStatus as string | undefined,
      configService: a.configService === "undefined" ? undefined : (a.configService as string | undefined),
      sourceRef: (a.sourceRef as string | undefined) || String(a.gitUrl || a.gitHubUrl || "").split("#")[1] || undefined,
    };
  }

  return {
    environment,

    async instanceExists(service, name) {
      return (await instance(service, name)) !== undefined;
    },

    async createStorage(name, password) {
      const sat = await ctx.getServiceAccessToken(STORAGE_SERVICE);
      await createInstance(ctx, STORAGE_SERVICE, sat, { name, RootUser: "root", RootPassword: password });
      return ready(STORAGE_SERVICE, name);
    },

    async storageAccess(name) {
      const found = await instance(STORAGE_SERVICE, name);
      const url = found?.url;
      const password = found?.RootPassword;
      if (typeof url !== "string" || !url || typeof password !== "string" || !password) return undefined;
      return { url, password };
    },

    async removeInstance(service, name) {
      await untilGone(
        async () => {
          const sat = await ctx.getServiceAccessToken(service);
          await removeInstance(ctx, service, name, sat);
        },
        async () => (await instance(service, name)) !== undefined,
        `${service} ${name}`,
      );
    },

    async createParameterStore(name) {
      const created = await deploy<{ configApiKey?: string }>("POST", "/parameter-stores", { name, enableSecrets: true });
      if (!created?.configApiKey) throw new OscError(`Parameter store ${name} returned no API key`);
      await ready(CONFIG_SERVICE, name);
      // The app runner looks the store up by name when it starts, and that
      // lookup answers 404 for a while after the store is ready.  An app
      // created in that window never starts, so wait it out here.
      const deadline = Date.now() + 120_000;
      while (!(await deploy("GET", `/parameter-stores/${encodeURIComponent(name)}`).then(() => true, () => false))) {
        if (Date.now() > deadline) break;
        await sleep(3000);
      }
      return created.configApiKey;
    },

    async parameterStoreKey(name) {
      const info = await deploy<{ configApiKey?: string }>("GET", `/parameter-stores/${encodeURIComponent(name)}`);
      return info?.configApiKey || undefined;
    },

    // A store that was just created can answer 404 to the delete and turn up
    // a moment later (alanifconfig was left behind, 2026-11-17), so it is
    // deleted again until it has stayed gone for a while.
    async removeParameterStore(name) {
      await untilGone(
        async () => {
          try {
            await deploy("DELETE", `/parameter-stores/${encodeURIComponent(name)}`);
          } catch (err) {
            if (!(err instanceof OscError && err.status === 404)) throw err;
          }
        },
        async () =>
          (await instance(CONFIG_SERVICE, name)) !== undefined ||
          (await deploy("GET", `/parameter-stores/${encodeURIComponent(name)}`).then(() => true, (err) => {
            if (err instanceof OscError && err.status === 404) return false;
            throw err;
          })),
        `Parameter store ${name}`,
      );
    },

    async writeParameters(store, apiKey, params) {
      // The lookup can miss or lack the address for a while after the store
      // was reported ready, so wait for it rather than give up at once.
      const url = await until(() => address(CONFIG_SERVICE, store),
        () => new OscError(`Parameter store ${store} has no address yet`));
      const base = url.replace(/\/$/, "");
      const sat = await ctx.getServiceAccessToken(CONFIG_SERVICE);
      const headers = { "x-jwt": `Bearer ${sat}`, "x-config-api-key": apiKey, "Content-Type": "application/json" };
      for (const p of params) {
        const body = JSON.stringify({ key: p.key, value: p.value, secret: p.secret ?? false });
        let res = await configCall(`${base}/api/v1/config`, { method: "POST", headers, body });
        // An existing key is updated in place.
        if (res.status === 409 || res.status === 400) {
          res = await configCall(`${base}/api/v1/config/${encodeURIComponent(p.key)}`, {
            method: "PUT",
            headers,
            body: JSON.stringify({ value: p.value, secret: p.secret ?? false }),
          });
        }
        if (!res.ok) throw new OscError(`Writing ${p.key} to ${store} → ${res.status}`, res.status);
      }
    },

    async readParameter(store, apiKey, key) {
      const url = await address(CONFIG_SERVICE, store);
      if (!url) return undefined;
      const res = await fetch(`${url.replace(/\/$/, "")}/api/v1/config/${encodeURIComponent(key)}`, {
        headers: { "x-jwt": `Bearer ${await ctx.getServiceAccessToken(CONFIG_SERVICE)}`, "x-config-api-key": apiKey },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) return undefined;
      const { value } = (await res.json()) as { value?: unknown };
      return typeof value === "string" && value ? value : undefined;
    },

    async listApps() {
      const apps = await deploy<Record<string, unknown>[]>("GET", "/myapps");
      return (apps ?? []).map(toApp);
    },

    async createApp(app) {
      const body: Record<string, unknown> = {
        name: app.name,
        type: "nodejs",
        gitUrl: app.gitUrl,
        configService: app.configService,
        configApiKey: app.configApiKey,
      };
      if (app.sourceRef) body.sourceRef = app.sourceRef;
      if (app.gitToken) body.gitToken = app.gitToken;
      return toApp(await deploy<Record<string, unknown>>("POST", "/myapps", body));
    },

    async getApp(id) {
      try {
        const a = await deploy<Record<string, unknown>>("GET", `/myapps/${encodeURIComponent(id)}`);
        return a?.id || a?.name ? toApp(a) : undefined;
      } catch (err) {
        if (err instanceof OscError && err.status === 404) return undefined;
        throw err;
      }
    },

    async restartApp(id, rebuild) {
      await deploy("PUT", `/myapps/${encodeURIComponent(id)}${rebuild ? "?rebuild=true" : ""}`);
    },

    async setSourceRef(id, ref) {
      await deploy("PATCH", `/myapps/${encodeURIComponent(id)}/source-ref`, { sourceRef: ref });
    },

    async removeApp(id) {
      try {
        await deploy("DELETE", `/myapps/${encodeURIComponent(id)}`);
      } catch (err) {
        if (!(err instanceof OscError && err.status === 404)) throw err;
      }
    },

    async domainAvailable(domain) {
      const out = await deploy<{ available?: boolean }>("GET", `/mydomains/available/${encodeURIComponent(domain)}`);
      return out?.available === true;
    },

    async addDomain(appName, domain) {
      await deploy("POST", "/mydomains", { domain, instanceName: appName, serviceId: APP_RUNNER });
    },

    async removeDomain(appName, domain) {
      try {
        await deploy("DELETE", `/mydomains/${APP_RUNNER}/${encodeURIComponent(appName)}/${encodeURIComponent(domain)}`);
      } catch (err) {
        if (!(err instanceof OscError && err.status === 404)) throw err;
      }
    },

    async listDomains() {
      const all = await deploy<{ instanceName: string; domain: string; serviceId: string }[]>("GET", "/mydomains");
      const out = new Map<string, string[]>();
      for (const d of all ?? []) {
        if (d.serviceId !== APP_RUNNER) continue;
        out.set(d.instanceName, [...(out.get(d.instanceName) ?? []), d.domain]);
      }
      return out;
    },

    // A token of the installation's own, so the backend does not depend on
    // the user's one-hour session token.  OSC caps it at 90 days; signing in
    // again on this page renews it.
    async mintToken(name, purpose) {
      const out = await call<{ token?: string }>("POST", ACCOUNT, { name, purpose, expiryDays: 90 });
      if (!out?.token) throw new OscError("Liivo Cloud returned no token");
      return out.token;
    },

    async revokeTokens(prefix, keep) {
      const tokens = await call<{ id: string; name: string; revoked?: boolean }[]>("GET", ACCOUNT);
      for (const t of tokens ?? []) {
        if (t.name.startsWith(prefix) && t.name !== keep && !t.revoked) {
          await call("PATCH", `${ACCOUNT}/${encodeURIComponent(t.id)}`, { action: "revoke" });
        }
      }
    },

    async tokensLeft() {
      try {
        const out = await call<{ remainingTokens?: number }>("GET", `${MONEY}/mytokencount`);
        return out?.remainingTokens;
      } catch {
        return undefined;
      }
    },

    async plan() {
      try {
        const out = await call<{ plan?: string; planName?: string }>("GET", `${MONEY}/mytenantplan`);
        return out?.plan ?? out?.planName;
      } catch {
        return undefined;
      }
    },
  };
}

/**
 * Polls probe until it returns something.  A probe that throws counts as
 * "not yet"; after the deadline its last error is thrown, or else timeout().
 */
export async function until<T>(
  probe: () => Promise<T | undefined>,
  timeout: () => Error,
  timeoutMs = 120_000,
  pollMs = 2000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    let failure: unknown;
    try {
      const found = await probe();
      if (found !== undefined) return found;
    } catch (err) {
      failure = err;
    }
    if (Date.now() >= deadline) throw failure ?? timeout();
    await sleep(pollMs);
  }
}

/**
 * Removes something and keeps removing it until it has stayed gone for
 * `settle` checks in a row.  A lookup that fails counts as still there.
 */
export async function untilGone(
  remove: () => Promise<void>,
  exists: () => Promise<boolean>,
  what: string,
  timeoutMs = 120_000,
  pollMs = 3000,
  settle = 3,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let gone = 0;
  let failure: unknown;
  for (;;) {
    if (gone === 0) {
      try {
        await remove();
        failure = undefined;
      } catch (err) {
        failure = err;
      }
    }
    const there = await exists().catch(() => true);
    gone = there ? 0 : gone + 1;
    if (gone >= settle) return;
    if (Date.now() >= deadline) throw failure ?? new OscError(`${what} could not be removed`);
    await sleep(pollMs);
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
