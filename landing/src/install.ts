/**
 * Raises one club's Courtside in the club's own tenant, step by step, and
 * tears it down again.  Creates what `deploy/main.tf` creates: storage, a
 * parameter store holding every setting, and the app that is both backend and
 * website.  Restreamer is left to the backend, as there.
 */

import crypto from "node:crypto";
import { App, APP_RUNNER, CONFIG_SERVICE, Osc, OscError, Parameter, RESTREAMER_SERVICE, STORAGE_SERVICE, sleep } from "./osc.js";

export interface Source {
  gitUrl: string;
  ref?: string;
  /** Only while the repository is private.  Never handed to tenants outside the allow-list. */
  token?: string;
  tokenTenants?: string[];
  /** The viewer app's central, once there is one. */
  central?: Central;
}

export interface Request {
  club: string;
  displayName: string;
  tenant: string;
}

export type Step = "check" | "storage" | "token" | "config" | "app" | "build" | "online";
export const STEPS: Step[] = ["check", "storage", "token", "config", "app", "build", "online"];

export type Reason = "taken" | "source" | "build" | "slow" | "unreachable" | "signin" | "unknown";

/** A failure the installer understands, with what the user can do about it. */
export class InstallError extends Error {
  constructor(message: string, readonly reason: Reason) {
    super(message);
  }
}

function reasonOf(err: unknown): Reason {
  if (err instanceof InstallError) return err.reason;
  if (err instanceof OscError && (err.status === 401 || err.status === 403)) return "signin";
  if (err instanceof OscError && err.status !== undefined && (err.status === 429 || err.status >= 500)) return "unreachable";
  return "unknown";
}

export interface Job {
  club: string;
  tenant: string;
  step: Step;
  state: "running" | "done" | "failed";
  error?: string;
  /** Why it failed, so the page can say what to do about it. */
  reason?: Reason;
  /** The first build failed and is being tried again. */
  retrying?: boolean;
  siteUrl?: string;
  setupCode?: string;
  startedAt: number;
  finishedAt?: number;
}

export function names(club: string) {
  return {
    storage: `${club}storage`,
    store: `${club}config`,
    app: `${club}api`,
    restreamer: `${club}restreamer`,
    tokenPrefix: `courtside-${club}-`,
  };
}

/**
 * The club's own address on the platform, e.g. myclub.apps.osaas.io.  These
 * names are shared by every OSC tenant, so one is only ever handed out once.
 */
export function siteDomain(club: string, environment = "prod"): string {
  return environment === "prod" ? `${club}.apps.osaas.io` : `${club}.apps.${environment}.osaas.io`;
}

/**
 * The longest short name that still gets its own address in this tenant.  OSC
 * names the proxy behind an address proxy-<tenant>-<app>-<runner>-<9 chars>,
 * and that name may be at most 63 characters, so a long tenant name leaves
 * less room for the club's.
 */
export function maxClubLength(tenant: string): number {
  return 63 - `proxy-${tenant}-${names("").app}-${APP_RUNNER}-123456789`.length;
}

const CLUB = /^[a-z][a-z0-9]{2,20}$/;

/** The reason a club name cannot be used, or undefined if it can. */
export function invalidClub(club: string): string | undefined {
  if (!CLUB.test(club)) return "Namnet ska vara 3–21 små bokstäver eller siffror och börja med en bokstav.";
  return undefined;
}

/** A setup code that is easy to read aloud: no lower case, no 0/O or 1/I. */
export function setupCode(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = crypto.randomBytes(8);
  const s = Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}

function secret(bytes: number): string {
  return crypto.randomBytes(bytes).toString("base64url").replace(/[-_]/g, "").slice(0, bytes);
}

export interface Timing {
  buildTimeout: number;
  onlineTimeout: number;
  poll: number;
  /** How long "failed" lasts before the app is rebuilt once. */
  rebuildAfter: number;
  /** How long "failed" must last, after that rebuild, before it is believed. */
  failedGrace: number;
}

const TIMING: Timing = {
  buildTimeout: 15 * 60_000,
  onlineTimeout: 5 * 60_000,
  poll: 5000,
  rebuildAfter: 60_000,
  failedGrace: 4 * 60_000,
};

/** Whether the token for a private repository may go to this tenant. */
function gitToken(source: Source, tenant: string): string | undefined {
  if (!source.token) return undefined;
  return source.tokenTenants?.includes(tenant) ? source.token : undefined;
}

export async function install(
  osc: Osc,
  req: Request,
  source: Source,
  job: Job,
  timing: Timing = TIMING,
  probe: (url: string) => Promise<boolean> = healthy
): Promise<void> {
  const n = names(req.club);
  // What this run has created, so a failure removes exactly that and nothing else.
  const undo: Array<() => Promise<void>> = [];
  // Work started but not yet awaited, settled before anything is undone.
  const inFlight: Promise<unknown>[] = [];
  let stepStart = Date.now();
  const lap = () => console.log(JSON.stringify({ msg: "install step", club: req.club, step: job.step, ms: Date.now() - stepStart }));
  const at = (step: Job["step"]) => {
    lap();
    job.step = step;
    stepStart = Date.now();
  };

  try {
    job.step = "check";
    const invalid = invalidClub(req.club);
    if (invalid) throw new InstallError(invalid, "taken");
    if (source.token && !gitToken(source, req.tenant)) {
      throw new InstallError("Courtside kan inte installeras i det här kontot ännu: källkoden är inte publicerad.", "source");
    }
    const apps = await osc.listApps();
    if (apps.some((a) => a.name === n.app)) throw new InstallError(`Det finns redan en Courtside som heter ${req.club}.`, "taken");
    if (await osc.instanceExists(STORAGE_SERVICE, n.storage)) {
      throw new InstallError(`Det finns redan lagring som heter ${n.storage}. Välj ett annat namn.`, "taken");
    }
    if (await osc.instanceExists(CONFIG_SERVICE, n.store)) {
      throw new InstallError(`Det finns redan en parameter store som heter ${n.store}. Välj ett annat namn.`, "taken");
    }
    if (req.club.length > maxClubLength(req.tenant)) {
      throw new InstallError(`Kortnamnet får vara högst ${maxClubLength(req.tenant)} tecken i ert konto, annars får plattformen ingen egen adress.`, "taken");
    }
    const domain = siteDomain(req.club, osc.environment);
    // Unknown is not a no: if the check itself fails, the address is tried
    // after the build and the platform's own address is used if it is taken.
    if ((await osc.domainAvailable(domain).catch(() => true)) === false) {
      throw new InstallError(`Adressen ${domain} är redan tagen. Välj ett annat kortnamn.`, "taken");
    }

    // Storage and the parameter store each take a minute or two to come up
    // and do not depend on each other, so both are created at once.
    at("storage");
    const storagePassword = secret(32);
    undo.push(() => osc.removeInstance(STORAGE_SERVICE, n.storage));
    const storage = osc.createStorage(n.storage, storagePassword);
    undo.push(() => osc.removeParameterStore(n.store));
    const store = osc.createParameterStore(n.store);
    inFlight.push(storage, store);
    for (const p of inFlight) p.catch(() => undefined);

    const tokenName = `${n.tokenPrefix}${Date.now().toString(36)}`;
    undo.push(() => osc.revokeTokens(n.tokenPrefix));
    const oscToken = await osc.mintToken(tokenName, `Courtside ${req.club}: starts and stops Restreamer`);
    const [storageEndpoint, apiKey] = await Promise.all([storage, store]);

    at("config");
    const code = setupCode();
    await osc.writeParameters(n.store, apiKey, [...centralParams(source.central, req.club, `https://${domain}`), ...platformParams({
      club: req.club,
      displayName: req.displayName,
      tenant: req.tenant,
      environment: osc.environment,
      setupCode: code,
      oscToken,
      storageUrl: storageEndpoint,
      storagePassword,
    })]);

    at("app");
    undo.push(() => osc.removeApp(n.app));
    const app = await osc.createApp({
      name: n.app,
      gitUrl: source.gitUrl,
      sourceRef: source.ref,
      gitToken: gitToken(source, req.tenant),
      configService: n.store,
      configApiKey: apiKey,
    });

    at("build");
    const built = await waitForBuild(osc, app.id, timing, probe, () => (job.retrying = true));

    at("online");
    const siteUrl = built.url.startsWith("http") ? built.url : `https://${built.url}`;
    await waitUntil(() => probe(`${siteUrl.replace(/\/$/, "")}/health`), timing.onlineTimeout, timing.poll,
      new InstallError("Courtside byggdes men svarar inte.", "slow"));

    const own = await ownAddress(osc, n.app, domain, undo, timing, probe);
    job.siteUrl = own ?? siteUrl;
    if (!own && connects(source.central, req.club)) {
      // It was told the address it was meant to have
      await osc.writeParameters(n.store, apiKey, centralParams(source.central, req.club, siteUrl))
        .then(() => osc.restartApp(app.id))
        .catch((err) => console.log(JSON.stringify({ msg: "could not correct the address", club: req.club, error: String(err) })));
    }
    job.setupCode = code;
    lap();
    job.state = "done";
  } catch (err) {
    job.state = "failed";
    job.error = err instanceof Error ? err.message : String(err);
    job.reason = reasonOf(err);
    console.log(JSON.stringify({ msg: "install failed", club: req.club, step: job.step, error: job.error }));
    await Promise.allSettled(inFlight);
    for (const step of undo.reverse()) {
      await step().catch(() => undefined);
    }
  } finally {
    job.finishedAt = Date.now();
  }
}

/**
 * Gives the app its own address.  Never fails the installation: if the name
 * was taken in the meantime or does not answer in time, the platform's own
 * address is used instead.
 */
async function ownAddress(
  osc: Osc,
  app: string,
  domain: string,
  undo: Array<() => Promise<void>>,
  timing: Timing,
  probe: (url: string) => Promise<boolean>
): Promise<string | undefined> {
  try {
    await osc.addDomain(app, domain);
  } catch (err) {
    console.log(JSON.stringify({ msg: "own address failed", app, domain, error: err instanceof Error ? err.message : String(err) }));
    return undefined;
  }
  undo.push(() => osc.removeDomain(app, domain));
  const url = `https://${domain}`;
  try {
    await waitUntil(() => probe(`${url}/health`), timing.onlineTimeout, timing.poll, new InstallError("", "slow"));
    return url;
  } catch {
    return undefined;
  }
}

async function waitForBuild(
  osc: Osc,
  id: string,
  timing: Timing,
  probe: (url: string) => Promise<boolean>,
  onRebuild: () => void
) {
  const deadline = Date.now() + timing.buildTimeout;
  // The platform reports "failed" for minutes during some first builds that
  // then come up fine, so the status alone is not trusted: an app that answers
  // on /health is built, whatever the status says, and a failure only counts
  // once it has lasted well past that.
  let failedSince = 0;
  let rebuilt = false;
  for (;;) {
    const app = await osc.getApp(id).catch(() => undefined);
    if (app?.url) {
      const url = app.url.startsWith("http") ? app.url : `https://${app.url}`;
      if (app.buildStatus === "running" || (await probe(`${url.replace(/\/$/, "")}/health`).catch(() => false))) {
        return app;
      }
    }
    if (app?.buildStatus === "failed") {
      failedSince ||= Date.now();
      // A first build that fails usually started before something it needs
      // was reachable.  One fresh rebuild fixes that, in far less time than
      // waiting for the platform to try again by itself.
      if (!rebuilt && Date.now() - failedSince > timing.rebuildAfter) {
        rebuilt = true;
        onRebuild();
        console.log(JSON.stringify({ msg: "build failed, rebuilding once", app: id }));
        await osc.restartApp(id, true).catch(() => undefined);
        failedSince = 0;
      } else if (Date.now() - failedSince > timing.failedGrace) {
        console.error(JSON.stringify({ msg: "build failed", app }));
        throw new InstallError("Bygget av Courtside misslyckades.", "build");
      }
    } else {
      failedSince = 0;
    }
    if (Date.now() > deadline) throw new InstallError("Bygget av Courtside tog för lång tid.", "slow");
    await sleep(timing.poll);
  }
}

async function waitUntil(check: () => Promise<boolean>, timeout: number, poll: number, failure: Error) {
  const deadline = Date.now() + timeout;
  while (!(await check().catch(() => false))) {
    if (Date.now() > deadline) throw failure;
    await sleep(poll);
  }
}

async function healthy(url: string): Promise<boolean> {
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  return res.ok;
}

/**
 * The central of the viewer app SportAlong, and the installations that are not
 * to be connected to it until they have been chosen one by one.
 */
export interface Central {
  url: string;
  except: string[];
}

export function centralFromEnv(env: NodeJS.ProcessEnv): Central | undefined {
  if (!env.SPORTALONG_URL) return undefined;
  const url = new URL(env.SPORTALONG_URL);
  if (url.protocol !== "https:") throw new Error("SPORTALONG_URL ska börja med https://");
  // Älta is in production and is never connected by itself
  return { url: url.origin, except: ["altabasket", "altaif", ...(env.SPORTALONG_EXCEPT ?? "").split(",").map((s) => s.trim()).filter(Boolean)] };
}

export function connects(central: Central | undefined, club: string): central is Central {
  return !!central && !central.except.includes(club);
}

/** With these the platform puts itself in the central's queue. It shows nothing until it is approved and the club has chosen to. */
function centralParams(central: Central | undefined, club: string, siteUrl: string): Parameter[] {
  if (!connects(central, club)) return [];
  return [{ key: "SPORTALONG_URL", value: central.url }, { key: "SITE_ADDRESS", value: siteUrl.replace(/\/$/, "") }];
}

/** Where an installation is reached: its own address when it has one, else the platform's. */
async function addressOf(osc: Osc, club: string, app: App): Promise<string | undefined> {
  const own = siteDomain(club, osc.environment);
  if ((await osc.listDomains()).get(app.name)?.includes(own)) return `https://${own}`;
  return app.url ? (app.url.startsWith("http") ? app.url : `https://${app.url}`) : undefined;
}

/**
 * Connects an installation made before there was a central. Never in the way
 * of what it is part of: without it the platform works as it did.
 */
async function connect(osc: Osc, club: string, app: App, central: Central | undefined): Promise<void> {
  if (!connects(central, club)) return;
  try {
    const n = names(club);
    const [apiKey, siteUrl] = await Promise.all([osc.parameterStoreKey(n.store), addressOf(osc, club, app)]);
    if (!apiKey || !siteUrl) throw new Error("no parameter store or address");
    await osc.writeParameters(n.store, apiKey, centralParams(central, club, siteUrl));
  } catch (err) {
    console.log(JSON.stringify({ msg: "could not connect to SportAlong", club, error: err instanceof Error ? err.message : String(err) }));
  }
}

/** Removes a club's whole installation, recordings included. */
export async function uninstall(osc: Osc, club: string): Promise<void> {
  const n = names(club);
  const errors: string[] = [];
  const attempt = async (what: string, f: () => Promise<void>) => {
    await f().catch((err) => errors.push(`${what}: ${err instanceof Error ? err.message : err}`));
  };
  await attempt("address", () => osc.removeDomain(n.app, siteDomain(club, osc.environment)));
  await attempt("app", () => osc.removeApp(n.app));
  await attempt("restreamer", async () => {
    if (await osc.instanceExists(RESTREAMER_SERVICE, n.restreamer)) await osc.removeInstance(RESTREAMER_SERVICE, n.restreamer);
  });
  await attempt("config", () => osc.removeParameterStore(n.store));
  await attempt("storage", () => osc.removeInstance(STORAGE_SERVICE, n.storage));
  await attempt("token", () => osc.revokeTokens(n.tokenPrefix));
  if (errors.length) throw new Error(`Allt kunde inte tas bort: ${errors.join("; ")}`);
}

/** Every setting the backend reads at start. */
function platformParams(p: {
  club: string;
  displayName: string;
  tenant: string;
  environment: string;
  setupCode: string;
  oscToken: string;
  storageUrl: string;
  storagePassword: string;
}): Parameter[] {
  return [
    { key: "API_KEY", value: secret(48), secret: true },
    { key: "SETUP_CODE", value: p.setupCode, secret: true },
    { key: "OSC_ACCESS_TOKEN", value: p.oscToken, secret: true },
    { key: "MINIO_SECRET_KEY", value: p.storagePassword, secret: true },
    { key: "OSC_TENANT", value: p.tenant },
    { key: "OSC_REGION", value: p.environment },
    { key: "OSC_INSTANCE_NAME", value: names(p.club).restreamer },
    { key: "PROCESS_PREFIX", value: `${p.club}-` },
    { key: "MINIO_ENDPOINT", value: p.storageUrl },
    { key: "MINIO_ACCESS_KEY", value: "root" },
    { key: "STORAGE_BUCKET", value: "recordings" },
    { key: "CLUB_NAME", value: p.displayName },
  ];
}

/**
 * Writes every setting back into a club's parameter store and restarts the
 * platform. For when the store has lost its values and the backend no longer
 * starts. Everything that matters lives in the club's storage and is kept:
 * recordings, viewer code, paired cameras and the look chosen in the admin
 * view. What only lived in the store is made anew: the API key, an OSC token,
 * and a setup code, with which the owner chooses a new admin code.
 */
export async function repair(osc: Osc, club: string, tenant: string, central?: Central): Promise<string> {
  const n = names(club);
  const app = (await osc.listApps()).find((a) => a.name === n.app);
  if (!app) throw new Error(`Hittar ingen Courtside som heter ${club}.`);
  const apiKey = await osc.parameterStoreKey(n.store);
  if (!apiKey) throw new Error(`Parameter storen ${n.store} saknas, så plattformen kan inte repareras härifrån.`);
  const storage = await osc.storageAccess(n.storage);
  if (!storage) throw new Error(`Lagringen ${n.storage} gick inte att läsa. Inspelningarna finns där; försök igen om en stund.`);

  const tokenName = `${n.tokenPrefix}${Date.now().toString(36)}`;
  const oscToken = await osc.mintToken(tokenName, `Courtside ${club}: starts and stops Restreamer`);
  const code = setupCode();
  await osc.writeParameters(n.store, apiKey, platformParams({
    club,
    // The name chosen at install is not kept anywhere else. The club can set
    // it again in the admin view, which keeps it in storage.
    displayName: club,
    tenant,
    environment: osc.environment,
    setupCode: code,
    oscToken,
    storageUrl: storage.url,
    storagePassword: storage.password,
  }));
  await connect(osc, club, app, central);
  await osc.restartApp(app.id);
  await osc.revokeTokens(n.tokenPrefix, tokenName);
  return code;
}

/**
 * Gives the installation a fresh OSC token.  OSC caps a minted token at 90
 * days, so a club renews it by signing in here; the backend gets it at restart.
 */
export async function renewToken(osc: Osc, club: string): Promise<void> {
  const n = names(club);
  const app = (await osc.listApps()).find((a) => a.name === n.app);
  if (!app) throw new Error(`Hittar ingen Courtside som heter ${club}.`);
  const apiKey = await osc.parameterStoreKey(n.store);
  if (!apiKey) throw new Error(`Parameter storen ${n.store} saknar nyckel.`);
  const tokenName = `${n.tokenPrefix}${Date.now().toString(36)}`;
  const token = await osc.mintToken(tokenName, `Courtside ${club}: starts and stops Restreamer`);
  await osc.writeParameters(n.store, apiKey, [{ key: "OSC_ACCESS_TOKEN", value: token, secret: true }]);
  await osc.restartApp(app.id);
  await osc.revokeTokens(n.tokenPrefix, tokenName);
}

/**
 * Lets the owner back into a club's admin view, whatever they forgot.  A new
 * setup code reopens first-run setup when the backend restarts; the viewer PIN
 * and every recording stay as they are.  Signing in with the OSC account that
 * owns the installation is the proof of ownership, so nobody else — Eyevinn
 * included — is needed for this.
 */
export async function resetAdmin(osc: Osc, club: string): Promise<string> {
  const n = names(club);
  const app = (await osc.listApps()).find((a) => a.name === n.app);
  if (!app) throw new Error(`Hittar ingen Courtside som heter ${club}.`);
  const apiKey = await osc.parameterStoreKey(n.store);
  if (!apiKey) throw new Error(`Parameter storen ${n.store} saknar nyckel.`);
  const code = setupCode();
  await osc.writeParameters(n.store, apiKey, [{ key: "SETUP_CODE", value: code, secret: true }]);
  await osc.restartApp(app.id);
  return code;
}

/** Something the owner can fix by waiting, as opposed to a failure. */
export class NotNow extends Error {}

/**
 * Moves a club's installation to another release.  The app is rebuilt from
 * that tag, which takes it offline for a few minutes, so it is refused while
 * a match is being broadcast.  Recordings and settings live in the club's
 * storage and parameter store and are not touched.
 */
export async function upgrade(
  osc: Osc,
  club: string,
  ref: string,
  live: (url: string, key?: string) => Promise<boolean> = broadcasting,
  central?: Central
): Promise<void> {
  const app = (await osc.listApps()).find((a) => a.name === names(club).app);
  if (!app) throw new Error(`Hittar ingen Courtside som heter ${club}.`);
  if (app.sourceRef === ref) return;
  if (app.buildStatus === "building") throw new NotNow("Plattformen byggs redan. Vänta tills den är igång och försök igen.");
  const url = app.url && (app.url.startsWith("http") ? app.url : `https://${app.url}`).replace(/\/$/, "");
  if (url && (await live(url, await platformKey(osc, club)))) throw new NotNow("Det pågår en sändning just nu. Uppdatera när matchen är slut.");
  await connect(osc, club, app, central);
  await osc.setSourceRef(app.id, ref);
}

/** The platform's own key. With it /health also counts the matches that only the invited may know of. */
async function platformKey(osc: Osc, club: string): Promise<string | undefined> {
  const { store } = names(club);
  try {
    const storeKey = await osc.parameterStoreKey(store);
    return storeKey && (await osc.readParameter(store, storeKey, "API_KEY"));
  } catch {
    console.log(JSON.stringify({ msg: "could not read the platform's key", club }));
    return undefined;
  }
}

/** Whether the installation is broadcasting, by its own /health.  Unknown counts as no. */
export async function broadcasting(url: string, key?: string): Promise<boolean> {
  try {
    const res = await fetch(`${url}/health`, {
      ...(key && { headers: { "x-api-key": key } }),
      // The key is for this address only
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return false;
    const health = (await res.json()) as { activeStreams?: number };
    return (health.activeStreams ?? 0) > 0;
  } catch {
    return false;
  }
}

export function sameRepo(a: string, b: string): boolean {
  const norm = (u: string) => u.toLowerCase().replace(/\.git$/, "").replace(/\/$/, "");
  return norm(a) === norm(b);
}
