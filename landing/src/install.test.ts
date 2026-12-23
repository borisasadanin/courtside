import { describe, expect, it, vi } from "vitest";
import { broadcasting, centralFromEnv, install, invalidClub, maxClubLength, Job, NotNow, renewToken, repair, resetAdmin, setupCode, uninstall, upgrade } from "./install.js";
import { App, CONFIG_SERVICE, NewApp, Osc, Parameter, RESTREAMER_SERVICE, STORAGE_SERVICE } from "./osc.js";

/** An OSC tenant in memory. */
function fakeTenant(opts: { failAt?: string; buildStatus?: string; takenDomain?: string; fixedByRebuild?: boolean } = {}) {
  const instances = new Set<string>();
  const passwords = new Map<string, string>();
  const stores = new Map<string, Map<string, Parameter>>();
  const apps = new Map<string, App & { body: NewApp }>();
  const tokens = new Map<string, boolean>();
  const domains = new Map<string, string>();
  const calls: string[] = [];
  const fail = (what: string) => {
    calls.push(what);
    if (opts.failAt === what) throw new Error(`${what} failed`);
  };

  const osc: Osc = {
    environment: "prod",
    async instanceExists(service, name) {
      return instances.has(`${service}/${name}`);
    },
    async createStorage(name, password) {
      fail("createStorage");
      instances.add(`${STORAGE_SERVICE}/${name}`);
      passwords.set(name, password);
      return `https://tenant-${name}.minio-minio.auto.prod.osaas.io`;
    },
    async storageAccess(name) {
      if (!instances.has(`${STORAGE_SERVICE}/${name}`)) return undefined;
      return { url: `https://tenant-${name}.minio-minio.auto.prod.osaas.io`, password: passwords.get(name)! };
    },
    async removeInstance(service, name) {
      calls.push(`remove ${service}/${name}`);
      instances.delete(`${service}/${name}`);
    },
    async createParameterStore(name) {
      fail("createParameterStore");
      instances.add(`${CONFIG_SERVICE}/${name}`);
      stores.set(name, new Map());
      return "store-key";
    },
    async parameterStoreKey(name) {
      return stores.has(name) ? "store-key" : undefined;
    },
    async removeParameterStore(name) {
      calls.push(`remove store ${name}`);
      stores.delete(name);
      instances.delete(`${CONFIG_SERVICE}/${name}`);
    },
    async writeParameters(store, apiKey, params) {
      fail("writeParameters");
      if (apiKey !== "store-key") throw new Error("wrong key");
      for (const p of params) stores.get(store)!.set(p.key, p);
    },
    async readParameter(store, apiKey, key) {
      fail("readParameter");
      return apiKey === "store-key" ? stores.get(store)?.get(key)?.value : undefined;
    },
    async listApps() {
      return [...apps.values()];
    },
    async domainAvailable(domain) {
      return !domains.has(domain) && !(opts.takenDomain === domain);
    },
    async addDomain(app, domain) {
      fail("addDomain");
      domains.set(domain, app);
    },
    async removeDomain(_app, domain) {
      calls.push(`remove domain ${domain}`);
      domains.delete(domain);
    },
    async listDomains() {
      const out = new Map<string, string[]>();
      for (const [d, a] of domains) out.set(a, [...(out.get(a) ?? []), d]);
      return out;
    },
    async createApp(body) {
      fail("createApp");
      const app = { id: body.name, name: body.name, url: "", gitUrl: body.gitUrl, sourceRef: body.sourceRef, buildStatus: "building", body };
      apps.set(app.id, app);
      return app;
    },
    async getApp(id) {
      const a = apps.get(id);
      if (!a) return undefined;
      return { ...a, buildStatus: opts.buildStatus ?? "running", url: `https://abc123.apps.osaas.io` };
    },
    async restartApp(id, rebuild) {
      calls.push(rebuild ? `rebuild ${id}` : `restart ${id}`);
      if (rebuild && opts.buildStatus === "failed" && opts.fixedByRebuild) opts.buildStatus = "running";
    },
    async setSourceRef(id, ref) {
      calls.push(`ref ${id} ${ref}`);
      apps.get(id)!.sourceRef = ref;
    },
    async removeApp(id) {
      calls.push(`remove app ${id}`);
      apps.delete(id);
    },
    async mintToken(name) {
      fail("mintToken");
      tokens.set(name, true);
      return `pat-${name}`;
    },
    async revokeTokens(prefix, keep) {
      for (const name of tokens.keys()) if (name.startsWith(prefix) && name !== keep) tokens.set(name, false);
    },
    async tokensLeft() {
      return 500;
    },
    async plan() {
      return "PERSONAL";
    },
  };
  return { osc, instances, stores, apps, tokens, calls, domains };
}

const fast = { buildTimeout: 1000, onlineTimeout: 200, poll: 1, rebuildAfter: 10, failedGrace: 50 };
const source = { gitUrl: "https://github.com/x/courtside" };
const newJob = (): Job => ({ club: "alta", tenant: "t1", step: "check", state: "running", startedAt: Date.now() });
const req = { club: "alta", displayName: "Älta IF Basket", tenant: "t1" };

describe("install", () => {
  it("creates storage, configuration and the app, and hands back address and setup code", async () => {
    const t = fakeTenant();
    const job = newJob();
    await install(t.osc, req, source, job, fast, async () => true);

    expect(job.state).toBe("done");
    expect(job.siteUrl).toBe("https://alta.apps.osaas.io");
    expect(t.domains.get("alta.apps.osaas.io")).toBe("altaapi");
    expect(job.setupCode).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);

    expect(t.instances.has(`${STORAGE_SERVICE}/altastorage`)).toBe(true);
    const params = t.stores.get("altaconfig")!;
    expect(params.get("SETUP_CODE")?.value).toBe(job.setupCode);
    expect(params.get("SETUP_CODE")?.secret).toBe(true);
    expect(params.get("OSC_ACCESS_TOKEN")?.value).toMatch(/^pat-courtside-alta-/);
    expect(params.get("OSC_TENANT")?.value).toBe("t1");
    expect(params.get("OSC_INSTANCE_NAME")?.value).toBe("altarestreamer");
    expect(params.get("MINIO_ENDPOINT")?.value).toContain("altastorage");
    expect(params.get("CLUB_NAME")?.value).toBe("Älta IF Basket");
    expect(params.has("ADMIN_PIN")).toBe(false);

    const app = t.apps.get("altaapi")!;
    expect(app.body.configService).toBe("altaconfig");
    expect(app.body.configApiKey).toBe("store-key");
    expect(app.body.gitToken).toBeUndefined();
  });

  it.each(["createStorage", "mintToken", "createParameterStore", "writeParameters", "createApp"])(
    "removes what it created when %s fails",
    async (failAt) => {
      const t = fakeTenant({ failAt });
      const job = newJob();
      await install(t.osc, req, source, job, fast, async () => true);

      expect(job.state).toBe("failed");
      expect(job.error).toContain(failAt);
      expect(t.instances.size).toBe(0);
      expect(t.stores.size).toBe(0);
      expect(t.apps.size).toBe(0);
      expect([...t.tokens.values()].some(Boolean)).toBe(false);
    }
  );

  it("removes everything when the build fails", async () => {
    const t = fakeTenant({ buildStatus: "failed" });
    const job = newJob();
    await install(t.osc, req, source, job, { ...fast, buildTimeout: 200 }, async () => false);
    expect(job.state).toBe("failed");
    expect(job.error).toMatch(/misslyckades/);
    expect(t.apps.size).toBe(0);
    expect(t.instances.size).toBe(0);
  });

  it("rebuilds a failed first build once, and carries on when that helps", async () => {
    const t = fakeTenant({ buildStatus: "failed", fixedByRebuild: true });
    const job = newJob();
    await install(t.osc, req, source, job, fast, async () => t.calls.includes("rebuild altaapi"));
    expect(t.calls.filter((c) => c === "rebuild altaapi")).toHaveLength(1);
    expect(job.state).toBe("done");
  });

  it("says why it failed, so the page can tell the user what to do", async () => {
    const taken = fakeTenant({ takenDomain: "alta.apps.osaas.io" });
    const a = newJob();
    await install(taken.osc, req, source, a, fast, async () => true);
    expect(a.reason).toBe("taken");

    const broken = fakeTenant({ buildStatus: "failed" });
    const b = newJob();
    await install(broken.osc, req, source, b, { ...fast, buildTimeout: 500 }, async () => false);
    expect(b.reason).toBe("build");
    expect(b.retrying).toBe(true);

    const odd = fakeTenant({ failAt: "createApp" });
    const c = newJob();
    await install(odd.osc, req, source, c, fast, async () => true);
    expect(c.reason).toBe("unknown");
  });

  it("rebuilds only once before giving up", async () => {
    const t = fakeTenant({ buildStatus: "failed" });
    const job = newJob();
    await install(t.osc, req, source, job, { ...fast, buildTimeout: 500 }, async () => false);
    expect(t.calls.filter((c) => c === "rebuild altaapi")).toHaveLength(1);
    expect(job.state).toBe("failed");
  });

  it("refuses an address another account already has, before creating anything", async () => {
    const t = fakeTenant({ takenDomain: "alta.apps.osaas.io" });
    const job = newJob();
    await install(t.osc, req, source, job, fast, async () => true);
    expect(job.state).toBe("failed");
    expect(job.error).toMatch(/redan tagen/);
    expect(t.calls).not.toContain("createStorage");
  });

  it("refuses a short name too long for an address of its own in this tenant, before creating anything", async () => {
    const t = fakeTenant();
    const job = newJob();
    await install(t.osc, { ...req, club: "dorisbaskettest", tenant: "borisswork" }, source, job, fast, async () => true);
    expect(job.state).toBe("failed");
    expect(job.reason).toBe("taken");
    expect(job.error).toMatch(/högst 14 tecken/);
    expect(t.calls).not.toContain("createStorage");
  });

  it("falls back to the platform's address if the own one cannot be mapped", async () => {
    const t = fakeTenant({ failAt: "addDomain" });
    const job = newJob();
    await install(t.osc, req, source, job, fast, async () => true);
    expect(job.state).toBe("done");
    expect(job.siteUrl).toBe("https://abc123.apps.osaas.io");
  });

  it("trusts an app that answers even while the platform still says failed", async () => {
    const t = fakeTenant({ buildStatus: "failed" });
    const job = newJob();
    await install(t.osc, req, source, job, fast, async () => true);
    expect(job.state).toBe("done");
    expect(t.apps.size).toBe(1);
  });

  it("removes everything when the app never answers", async () => {
    const t = fakeTenant();
    const job = newJob();
    await install(t.osc, req, source, job, fast, async () => false);
    expect(job.state).toBe("failed");
    expect(job.step).toBe("online");
    expect(t.apps.size).toBe(0);
  });

  it("refuses a name already in use, and leaves the existing installation alone", async () => {
    const t = fakeTenant();
    await install(t.osc, req, source, newJob(), fast, async () => true);
    const before = t.calls.length;

    const job = newJob();
    await install(t.osc, req, source, job, fast, async () => true);
    expect(job.state).toBe("failed");
    expect(job.error).toContain("finns redan");
    expect(t.calls.slice(before).filter((c) => c.startsWith("remove"))).toEqual([]);
    expect(t.apps.has("altaapi")).toBe(true);
  });

  it("refuses when storage of that name already exists", async () => {
    const t = fakeTenant();
    t.instances.add(`${STORAGE_SERVICE}/altastorage`);
    const job = newJob();
    await install(t.osc, req, source, job, fast, async () => true);
    expect(job.state).toBe("failed");
    expect(t.instances.has(`${STORAGE_SERVICE}/altastorage`)).toBe(true);
  });

  it("gives the repository token only to allowed tenants", async () => {
    const withToken = { ...source, token: "ghp_secret", tokenTenants: ["t1"] };

    const allowed = fakeTenant();
    await install(allowed.osc, req, withToken, newJob(), fast, async () => true);
    expect(allowed.apps.get("altaapi")!.body.gitToken).toBe("ghp_secret");

    const other = fakeTenant();
    const job = newJob();
    await install(other.osc, { ...req, tenant: "t2" }, withToken, job, fast, async () => true);
    expect(job.state).toBe("failed");
    expect(other.apps.size).toBe(0);
    expect(other.calls).not.toContain("createStorage");
  });
});

describe("uninstall", () => {
  it("removes the app, Restreamer, configuration, storage and token", async () => {
    const t = fakeTenant();
    await install(t.osc, req, source, newJob(), fast, async () => true);
    t.instances.add(`${RESTREAMER_SERVICE}/altarestreamer`);

    await uninstall(t.osc, "alta");
    expect(t.apps.size).toBe(0);
    expect(t.instances.size).toBe(0);
    expect(t.stores.size).toBe(0);
    expect([...t.tokens.values()].some(Boolean)).toBe(false);
  });
});

describe("renewToken", () => {
  it("writes a new token, restarts the app and revokes only the old one", async () => {
    const t = fakeTenant();
    await install(t.osc, req, source, newJob(), fast, async () => true);
    const old = t.stores.get("altaconfig")!.get("OSC_ACCESS_TOKEN")!.value;
    await new Promise((r) => setTimeout(r, 2));

    await renewToken(t.osc, "alta");
    const fresh = t.stores.get("altaconfig")!.get("OSC_ACCESS_TOKEN")!.value;
    expect(fresh).not.toBe(old);
    expect(t.calls).toContain("restart altaapi");
    expect(t.tokens.get(old.replace(/^pat-/, ""))).toBe(false);
    expect(t.tokens.get(fresh.replace(/^pat-/, ""))).toBe(true);
  });
});

describe("resetAdmin", () => {
  it("writes a new setup code and restarts the app, leaving the rest alone", async () => {
    const t = fakeTenant();
    await install(t.osc, req, source, newJob(), fast, async () => true);
    const store = t.stores.get("altaconfig")!;
    const old = store.get("SETUP_CODE")!.value;
    const apiKey = store.get("API_KEY")?.value;

    const code = await resetAdmin(t.osc, "alta");
    expect(code).not.toBe(old);
    expect(store.get("SETUP_CODE")!.value).toBe(code);
    expect(store.get("API_KEY")?.value).toBe(apiKey);
    expect(t.calls).toContain("restart altaapi");
  });

  it("refuses a club that is not installed", async () => {
    await expect(resetAdmin(fakeTenant().osc, "nobody")).rejects.toThrow(/Hittar ingen/);
  });
});

describe("upgrade", () => {
  async function installed(app: { url?: string; buildStatus?: string } = {}) {
    const t = fakeTenant();
    await install(t.osc, req, { ...source, ref: "v0.2.0" }, newJob(), fast, async () => true);
    Object.assign(t.apps.get("altaapi")!, { url: "abc123.apps.osaas.io", buildStatus: "running", ...app });
    return t;
  }
  const idle = async () => false;

  it("installs pinned to the release it was given", async () => {
    const t = await installed();
    expect(t.apps.get("altaapi")!.body.sourceRef).toBe("v0.2.0");
  });

  it("rebuilds the app from the new release, leaving settings alone", async () => {
    const t = await installed();
    const before = new Map(t.stores.get("altaconfig"));
    await upgrade(t.osc, "alta", "v0.3.0", idle);
    expect(t.calls).toContain("ref altaapi v0.3.0");
    expect(t.stores.get("altaconfig")).toEqual(before);
  });

  it("waits while a match is being broadcast", async () => {
    const t = await installed();
    let asked = "";
    const live = async (url: string) => ((asked = url), true);
    await expect(upgrade(t.osc, "alta", "v0.3.0", live)).rejects.toBeInstanceOf(NotNow);
    expect(asked).toBe("https://abc123.apps.osaas.io");
    expect(t.calls.some((c) => c.startsWith("ref "))).toBe(false);
  });

  it("asks with the platform's key, so that a match only for the invited counts too", async () => {
    const t = await installed();
    const key = t.stores.get("altaconfig")!.get("API_KEY")!.value;
    let asked: string | undefined;
    await expect(upgrade(t.osc, "alta", "v0.3.0", async (_url, k) => ((asked = k), true))).rejects.toBeInstanceOf(NotNow);
    expect(asked).toBe(key);

    const seen: RequestInit[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      seen.push(init);
      return Response.json({ activeStreams: (init.headers as Record<string, string> | undefined)?.["x-api-key"] === key ? 1 : 0 });
    });
    try {
      expect(await broadcasting("https://alta.example", key)).toBe(true);
      expect(await broadcasting("https://alta.example")).toBe(false);
      expect(seen[0].redirect).toBe("error");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("goes on without the key when it cannot be read", async () => {
    const t = await installed();
    t.osc.readParameter = async () => { throw new Error("down"); };
    await upgrade(t.osc, "alta", "v0.3.0", idle);
    expect(t.calls).toContain("ref altaapi v0.3.0");
  });

  it("waits while the app is building", async () => {
    const t = await installed({ buildStatus: "building" });
    await expect(upgrade(t.osc, "alta", "v0.3.0", idle)).rejects.toBeInstanceOf(NotNow);
  });

  it("does nothing when the app already runs that release", async () => {
    const t = await installed();
    await upgrade(t.osc, "alta", "v0.2.0", idle);
    expect(t.calls.some((c) => c.startsWith("ref "))).toBe(false);
  });

  it("refuses a club that is not installed", async () => {
    await expect(upgrade(fakeTenant().osc, "nobody", "v0.3.0", idle)).rejects.toThrow(/Hittar ingen/);
  });
});

describe("names and codes", () => {
  it("accepts names OSC accepts", () => {
    expect(invalidClub("alta")).toBeUndefined();
    expect(invalidClub("altaif2")).toBeUndefined();
    for (const bad of ["al", "Alta", "älta", "2alta", "alta-if", "a".repeat(22), ""]) {
      expect(invalidClub(bad)).toBeDefined();
    }
  });

  it("leaves room for the proxy OSC puts in front of an own address", () => {
    // OSC refused proxy-borisswork-dorisbaskettestapi-eyevinn-web-runner-df46cf634 (64).
    expect(maxClubLength("borisswork")).toBe(14);
    expect("dorisbaskettest".length).toBeGreaterThan(maxClubLength("borisswork"));
  });

  it("makes setup codes without look-alike characters", () => {
    for (let i = 0; i < 200; i++) expect(setupCode()).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
  });
});

describe("repair", () => {
  it("writes back every setting an emptied store lost, with the storage it already had", async () => {
    const t = fakeTenant();
    await install(t.osc, req, source, newJob(), fast, async () => true);
    const store = t.stores.get("altaconfig")!;
    const before = new Map(store);
    store.clear(); // what OSC did

    const code = await repair(t.osc, "alta", "t1");

    expect([...store.keys()].sort()).toEqual([...before.keys()].sort());
    for (const key of ["MINIO_SECRET_KEY", "MINIO_ENDPOINT", "MINIO_ACCESS_KEY", "STORAGE_BUCKET", "OSC_TENANT", "OSC_INSTANCE_NAME", "PROCESS_PREFIX"]) {
      expect(store.get(key)?.value, key).toBe(before.get(key)?.value);
    }
    expect(store.get("SETUP_CODE")!.value).toBe(code);
    expect(t.calls).toContain("restart altaapi");
  });

  it("leaves the storage, and with it every recording, alone", async () => {
    const t = fakeTenant();
    await install(t.osc, req, source, newJob(), fast, async () => true);
    t.stores.get("altaconfig")!.clear();
    await repair(t.osc, "alta", "t1");
    expect(t.instances.has(`${STORAGE_SERVICE}/altastorage`)).toBe(true);
    expect(t.calls.filter((c) => c.startsWith("remove"))).toEqual([]);
  });

  it("keeps only the new OSC token", async () => {
    const t = fakeTenant();
    await install(t.osc, req, source, newJob(), fast, async () => true);
    await repair(t.osc, "alta", "t1");
    expect([...t.tokens.values()].filter(Boolean)).toHaveLength(1);
  });

  it("says so when the storage cannot be read, and writes nothing", async () => {
    const t = fakeTenant();
    await install(t.osc, req, source, newJob(), fast, async () => true);
    t.instances.delete(`${STORAGE_SERVICE}/altastorage`);
    const store = t.stores.get("altaconfig")!;
    store.clear();
    await expect(repair(t.osc, "alta", "t1")).rejects.toThrow(/Lagringen/);
    expect(store.size).toBe(0);
  });
});

describe("the viewer app's central", () => {
  const central = { url: "https://central.example", except: ["altabasket", "altaif"] };
  const told = (t: ReturnType<typeof fakeTenant>, club = "alta") =>
    ["SPORTALONG_URL", "SITE_ADDRESS"].map((k) => t.stores.get(`${club}config`)?.get(k)?.value);
  const yes = async () => true;
  const idle = async () => false;

  it("is told to a new installation, with the address it got", async () => {
    const t = fakeTenant();
    await install(t.osc, req, { ...source, central }, newJob(), fast, yes);
    expect(told(t)).toEqual(["https://central.example", "https://alta.apps.osaas.io"]);
    expect(t.calls).not.toContain("restart altaapi");

    const other = fakeTenant({ failAt: "addDomain" });
    await install(other.osc, req, { ...source, central }, newJob(), fast, yes);
    expect(told(other)).toEqual(["https://central.example", "https://abc123.apps.osaas.io"]);
    expect(other.calls).toContain("restart altaapi");
  });

  it("is told at an update and a repair, the same every time", async () => {
    const t = fakeTenant();
    await install(t.osc, req, { ...source, ref: "v0.2.0" }, newJob(), fast, yes);
    expect(told(t)).toEqual([undefined, undefined]);
    Object.assign(t.apps.get("altaapi")!, { url: "abc123.apps.osaas.io", buildStatus: "running" });
    await upgrade(t.osc, "alta", "v0.3.0", idle, central);
    const after = told(t);
    expect(after).toEqual(["https://central.example", "https://alta.apps.osaas.io"]);
    await upgrade(t.osc, "alta", "v0.4.0", idle, central);
    t.stores.get("altaconfig")!.clear();
    await repair(t.osc, "alta", "t1", central);
    expect(told(t)).toEqual(after);
  });

  it("never stops an update", async () => {
    const t = fakeTenant();
    await install(t.osc, req, { ...source, ref: "v0.2.0" }, newJob(), fast, yes);
    t.apps.get("altaapi")!.buildStatus = "running";
    t.osc.listDomains = async () => { throw new Error("down"); };
    await upgrade(t.osc, "alta", "v0.3.0", idle, central);
    expect(t.calls).toContain("ref altaapi v0.3.0");
    expect(told(t)).toEqual([undefined, undefined]);
  });

  it("leaves those in production alone", async () => {
    for (const club of ["altabasket", "altaif"]) {
      const t = fakeTenant();
      await install(t.osc, { ...req, club }, { ...source, ref: "v0.2.0" }, newJob(), fast, yes);
      t.apps.get(`${club}api`)!.buildStatus = "running";
      await upgrade(t.osc, club, "v0.3.0", idle, central);
      await repair(t.osc, club, "t1", central);
      expect(told(t, club)).toEqual([undefined, undefined]);
    }
  });

  it("is only ever https, and none unless set", () => {
    expect(centralFromEnv({})).toBeUndefined();
    expect(() => centralFromEnv({ SPORTALONG_URL: "http://central.example" })).toThrow();
    expect(centralFromEnv({ SPORTALONG_URL: "https://central.example/", SPORTALONG_EXCEPT: "a, b" })).toEqual({ url: "https://central.example", except: ["altabasket", "altaif", "a", "b"] });
  });
});
