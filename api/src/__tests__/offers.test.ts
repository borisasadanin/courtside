/**
 * Offers and coupons (#202, phase 0): the rules (#203–#205), the admin's
 * routes (#206), the coupons (#207) and fetching and redeeming them without
 * the viewer PIN (#208, #209), counted per surface (#220) and moved to the
 * coupon log a day after their end time (#221).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import rateLimit from "@fastify/rate-limit";
import { initServices, coupons, sponsors, sponsorStats, streamMeta } from "../state.js";
import { createAdminToken, createViewerToken } from "../auth.js";
import { mutableConfig } from "../config.js";
import { clubDate } from "../matches.js";
import { SPONSORS_KEY, type Sponsor, type SponsorSettings } from "../sponsors.js";
import { FETCH_MARGIN_MS, checkOffer, monthAfter, offerAllowed, offerFetchable, type SponsorOffer } from "../offers.js";
import { CouponStore, couponKey } from "../coupons.js";
import { couponLogKey, sweepCoupons } from "../coupon-log.js";
import { seasonOf } from "../sponsor-stats.js";
import sponsorRoutes from "../routes/sponsor-routes.js";
import offerRoutes from "../routes/offer-routes.js";
import { V081_FILE, memoryStorage } from "./sponsor-fakes.js";

vi.mock("@osaas/client-core", () => ({
  Context: class MockContext {},
  getInstance: vi.fn(),
  createInstance: vi.fn(),
  removeInstance: vi.fn(),
  getPortsForInstance: vi.fn(),
}));
vi.mock("../stream-meta-store.js", () => ({ saveStreamMetaSoon: vi.fn() }));

const ICA = "a1b2c3d4e5f6";
const HOUR = 60 * 60 * 1000;
const later = (ms: number) => new Date(Date.now() + ms).toISOString();

function settingsWith(sponsor: Partial<Sponsor>, packages?: SponsorSettings["packages"]): { s: SponsorSettings; sponsor: Sponsor } {
  const full: Sponsor = { id: ICA, name: "ICA", packageId: "platinum", teamIds: [], off: [], active: true, createdAt: "", updatedAt: "", ...sponsor };
  const s = {
    version: 2, clips: [], breakSeconds: {}, sponsors: [full], surfaces: {},
    packages: packages ?? [
      { id: "platinum", name: "Platinum", priority: 1, surfaces: [], offers: true },
      { id: "gold", name: "Guld", priority: 2, surfaces: [], offers: false },
    ],
  } as unknown as SponsorSettings;
  return { s, sponsor: full };
}

const offer = (o: Partial<SponsorOffer> = {}): SponsorOffer => ({
  text: "10 % på hela notan", fetch: "ongoing", endsAt: later(24 * HOUR), redeem: "staff", active: true, updatedAt: "", ...o,
});

describe("which offers a sponsor may give (#204)", () => {
  it("gives Platinum every mode without limit", () => {
    const { s, sponsor } = settingsWith({});
    expect(offerAllowed(s, sponsor)).toMatchObject({ modes: ["match", "matchday", "ongoing"], source: "package" });
  });

  it("gives a package without offers nothing, and says why", () => {
    const { s, sponsor } = settingsWith({ packageId: "gold" });
    const rules = offerAllowed(s, sponsor);
    expect(rules.modes).toEqual([]);
    expect(rules.reason).toMatch(/tillägg/);
  });

  it("gives a one-time add-on the match and the match day, never ongoing", () => {
    const { s, sponsor } = settingsWith({ packageId: "gold", offerAddon: { kind: "once", from: "2026-11-29" } });
    expect(offerAllowed(s, sponsor).modes).toEqual(["match", "matchday"]);
  });

  it("gives a month add-on every mode until its last day, and nothing after", () => {
    const until = later(10 * 24 * HOUR);
    const { s, sponsor } = settingsWith({ packageId: "gold", offerAddon: { kind: "month", from: "2026-11-29", until } });
    expect(offerAllowed(s, sponsor)).toMatchObject({ modes: ["match", "matchday", "ongoing"], maxEndsAt: until });
    expect(offerAllowed(s, sponsor, Date.parse(until) + 1).modes).toEqual([]);
  });

  it("ends a month add-on at the same date next month", () => {
    expect(monthAfter("2026-11-29")).toBe("2026-12-28T23:00:00.000Z");
    expect(monthAfter("2027-01-31")).toBe("2027-02-27T23:00:00.000Z");
  });
});

describe("what the admin sends (#203)", () => {
  const rules = { modes: ["match", "matchday", "ongoing"] as const, source: "package" as const };

  it("keeps a checked offer, its code and link", () => {
    const o = checkOffer({ text: "  10 %  rabatt ", code: "ALTA10", url: "https://ica.se/", fetch: "matchday", endsAt: later(HOUR), redeem: "show" }, undefined, { ...rules, modes: [...rules.modes] });
    expect(o).toMatchObject({ text: "10 % rabatt", code: "ALTA10", url: "https://ica.se/", fetch: "matchday", redeem: "show", active: true });
  });

  it("refuses an end time that has passed, a long text and an unknown mode", () => {
    const r = { ...rules, modes: [...rules.modes] };
    expect(() => checkOffer({ text: "x", fetch: "ongoing", endsAt: later(-HOUR) }, undefined, r)).toThrow(/passerat/);
    expect(() => checkOffer({ text: "x".repeat(121), fetch: "ongoing", endsAt: later(HOUR) }, undefined, r)).toThrow(/1–120/);
    expect(() => checkOffer({ text: "x", fetch: "always", endsAt: later(HOUR) }, undefined, r)).toThrow(/när/);
    expect(() => checkOffer({ text: "x", fetch: "ongoing", endsAt: later(HOUR), url: "ftp://x" }, undefined, r)).toThrow(/http/);
  });

  it("refuses a mode the package does not give, and an end time past the add-on", () => {
    expect(() => checkOffer({ text: "x", fetch: "ongoing", endsAt: later(HOUR) }, undefined, { modes: ["match", "matchday"], source: "once", reason: "Tills vidare kräver Platinum" }))
      .toThrow(/Tills vidare/);
    expect(() => checkOffer({ text: "x", fetch: "match", endsAt: later(5 * HOUR) }, undefined, { modes: ["match"], maxEndsAt: later(HOUR), source: "month" }))
      .toThrow(/högst/);
  });
});

describe("when a coupon can be fetched (#205)", () => {
  const today = clubDate();

  it("lets ongoing be fetched everywhere, the sponsor page too", () => {
    const { s, sponsor } = settingsWith({ offer: offer() });
    for (const place of ["live", "replay", "page"] as const) {
      expect(offerFetchable(s, sponsor, { place, today, matchDate: "2020-01-01" }).ok).toBe(true);
    }
  });

  it("lets the match day be fetched live and in replays the same day only", () => {
    const { s, sponsor } = settingsWith({ offer: offer({ fetch: "matchday" }) });
    expect(offerFetchable(s, sponsor, { place: "replay", today, matchDate: today }).ok).toBe(true);
    expect(offerFetchable(s, sponsor, { place: "replay", today, matchDate: "2020-01-01" }).ok).toBe(false);
    expect(offerFetchable(s, sponsor, { place: "page", today }).ok).toBe(false);
  });

  it("lets during the match be fetched live until a quarter of an hour after the whistle", () => {
    const { s, sponsor } = settingsWith({ offer: offer({ fetch: "match" }) });
    expect(offerFetchable(s, sponsor, { place: "live", today, matchDate: today }).ok).toBe(true);
    expect(offerFetchable(s, sponsor, { place: "live", today, matchDate: today, stoppedAt: later(-10 * 60 * 1000) }).ok).toBe(true);
    expect(offerFetchable(s, sponsor, { place: "live", today, matchDate: today, stoppedAt: later(-20 * 60 * 1000) }).ok).toBe(false);
    expect(offerFetchable(s, sponsor, { place: "replay", today, matchDate: today }).ok).toBe(false);
  });

  it("stops 30 minutes before the end time, and says when", () => {
    const endsAt = later(HOUR);
    const { s, sponsor } = settingsWith({ offer: offer({ endsAt }) });
    const v = offerFetchable(s, sponsor, { place: "page", today });
    expect(v).toEqual({ ok: true, fetchBefore: new Date(Date.parse(endsAt) - FETCH_MARGIN_MS).toISOString() });
    expect(offerFetchable(s, sponsor, { place: "page", today }, Date.parse(endsAt) - FETCH_MARGIN_MS).ok).toBe(false);
  });

  it("gives nothing for an offer switched off, an inactive sponsor or a lapsed add-on", () => {
    expect(offerFetchable(...pair({ offer: offer({ active: false }) }), { place: "page", today }).ok).toBe(false);
    expect(offerFetchable(...pair({ offer: offer(), active: false }), { place: "page", today }).ok).toBe(false);
    expect(offerFetchable(...pair({ packageId: "gold", offer: offer() }), { place: "page", today }).ok).toBe(false);
  });

  function pair(x: Partial<Sponsor>): [SponsorSettings, Sponsor] {
    const { s, sponsor } = settingsWith(x);
    return [s, sponsor];
  }
});

describe("the coupon store (#207)", () => {
  it("gives a coupon 128 random bits and redeems it once, however many tap at once", async () => {
    const storage = memoryStorage();
    const store = new CouponStore(storage as never);
    const c = await store.create({ sponsorId: ICA, sponsorName: "ICA", text: "x", endsAt: later(HOUR), redeem: "staff", surface: "p2", mode: "live" });
    expect(c.id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    const results = await Promise.allSettled([store.markRedeemed(c.id), store.markRedeemed(c.id), store.markRedeemed(c.id)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected").map((r) => (r as PromiseRejectedResult).reason.status)).toEqual([409, 409]);
    expect(JSON.parse(storage.files.get(couponKey(c.id))!.body.toString())).not.toHaveProperty("viewerId");
  });
});

describe("offers and coupons over HTTP (#206, #208, #209, #220)", () => {
  let app: FastifyInstance;
  let storage: ReturnType<typeof memoryStorage>;
  const admin = () => ({ "x-admin-token": createAdminToken() });
  const today = clubDate();

  beforeEach(async () => {
    storage = memoryStorage();
    storage.files.set(SPONSORS_KEY, { body: V081_FILE, type: "application/json" });
    initServices({} as never, storage as never, {} as never);
    await sponsors.ready();
    streamMeta.clear();
    streamMeta.set("s1", { name: "Kamera 1", createdAt: new Date().toISOString(), partNumber: 1, periodNumber: 1, completedParts: [], homeTeam: "Älta P12", awayTeam: "AIK" });
    // The viewer PIN is on: the coupon routes must work without it.
    mutableConfig.VIEWER_PIN = "1357";
    app = Fastify();
    await app.register(rateLimit, { global: false });
    await app.register(sponsorRoutes);
    await app.register(offerRoutes);
  });

  afterEach(async () => {
    mutableConfig.VIEWER_PIN = "";
    await app.close();
  });

  const putOffer = (body: object, id = ICA) =>
    app.inject({ method: "PUT", url: `/api/admin/sponsorship/sponsors/${id}/offer`, headers: admin(), payload: body });
  const fetchCoupon = (body: object, id = ICA) =>
    app.inject({ method: "POST", url: `/api/offers/${id}/coupons`, payload: body });

  it("refuses an offer for a sponsor in Guld, until it has an add-on", async () => {
    const refused = await putOffer({ text: "10 %", fetch: "match", endsAt: later(5 * HOUR) });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().error).toMatch(/tillägg/);

    const addon = await app.inject({ method: "PUT", url: `/api/admin/sponsorship/sponsors/${ICA}/offer-addon`, headers: admin(), payload: { kind: "once", from: today } });
    expect(addon.statusCode).toBe(200);
    const ok = await putOffer({ text: "10 %", fetch: "match", endsAt: later(5 * HOUR) });
    expect(ok.statusCode).toBe(200);
    // The one-time add-on is spent on this offer: it ends when the offer does.
    expect(ok.json().sponsor.offerAddon.until).toBe(ok.json().sponsor.offer.endsAt);
    expect(ok.json().sponsor.offerRules.modes).toEqual(["match", "matchday"]);
    expect((await putOffer({ fetch: "ongoing" })).statusCode).toBe(400);
  });

  it("wants the admin PIN for the offer routes", async () => {
    expect((await app.inject({ method: "PUT", url: `/api/admin/sponsorship/sponsors/${ICA}/offer`, payload: {} })).statusCode).toBe(401);
    expect((await app.inject({ method: "DELETE", url: `/api/admin/sponsorship/sponsors/${ICA}/offer-addon` })).statusCode).toBe(401);
  });

  describe("with an ongoing Platinum offer", () => {
    beforeEach(async () => {
      await sponsors.patchSponsor(ICA, { packageId: "platinum" });
      expect((await putOffer({ text: "10 % på hela notan", code: "ALTA10", fetch: "ongoing", endsAt: later(5 * HOUR) })).statusCode).toBe(200);
    });

    it("fetches a coupon without the PIN, and gives the same one back to the same browser", async () => {
      const first = await fetchCoupon({ stream: "s1", surface: "p2" });
      expect(first.statusCode).toBe(201);
      const coupon = first.json().coupon;
      expect(coupon).toMatchObject({ text: "10 % på hela notan", code: "ALTA10", redeem: "staff", expired: false, match: { name: "Älta P12 – AIK" } });

      const again = await fetchCoupon({ stream: "s1", surface: "p2", have: coupon.id });
      expect(again.statusCode).toBe(200);
      expect(again.json()).toMatchObject({ reused: true, coupon: { id: coupon.id } });

      const other = await fetchCoupon({ stream: "s1", surface: "p2" });
      expect(other.json().coupon.id).not.toBe(coupon.id);

      // Counted per surface: three opened, two new coupons.
      expect(sponsorStats.counts("s1")!.sponsors[ICA].surfaces.p2.live).toMatchObject({ opened: 3, fetched: 2, redeemed: 0 });
    });

    it("keeps the end time a coupon was fetched with when the admin changes it", async () => {
      const c = (await fetchCoupon({ stream: "s1", surface: "end" })).json().coupon;
      await putOffer({ endsAt: later(9 * HOUR) });
      const read = await app.inject({ url: `/api/coupons/${c.id}` });
      expect(read.json().coupon.endsAt).toBe(c.endsAt);
      // A new end time is a new offer: the old coupon is not handed back.
      expect((await fetchCoupon({ stream: "s1", surface: "end", have: c.id })).statusCode).toBe(201);
    });

    it("redeems once, then says it is redeemed", async () => {
      const c = (await fetchCoupon({ stream: "s1", surface: "p2" })).json().coupon;
      const ok = await app.inject({ method: "POST", url: `/api/coupons/${c.id}/redeem` });
      expect(ok.statusCode).toBe(200);
      expect(ok.json().coupon.redeemedAt).toBeTruthy();
      const again = await app.inject({ method: "POST", url: `/api/coupons/${c.id}/redeem` });
      expect(again.statusCode).toBe(409);
      expect(sponsorStats.counts("s1")!.sponsors[ICA].surfaces.p2.live!.redeemed).toBe(1);
    });

    it("refuses to redeem an expired coupon and a show-only one", async () => {
      const c = (await fetchCoupon({ stream: "s1", surface: "p2" })).json().coupon;
      const stored = JSON.parse(storage.files.get(couponKey(c.id))!.body.toString());
      storage.files.set(couponKey(c.id), { body: JSON.stringify({ ...stored, endsAt: later(-1000) }), type: "application/json" });
      expect((await app.inject({ method: "POST", url: `/api/coupons/${c.id}/redeem` })).statusCode).toBe(410);
      expect((await app.inject({ url: `/api/coupons/${c.id}` })).json().coupon.expired).toBe(true);

      await putOffer({ redeem: "show" });
      const show = (await fetchCoupon({ stream: "s1", surface: "p2" })).json().coupon;
      expect((await app.inject({ method: "POST", url: `/api/coupons/${show.id}/redeem` })).statusCode).toBe(400);
    });

    it("answers 410 once the offer is switched off, and still counts the scan", async () => {
      await app.inject({ method: "DELETE", url: `/api/admin/sponsorship/sponsors/${ICA}/offer`, headers: admin() });
      const res = await fetchCoupon({ stream: "s1", surface: "p1" });
      expect(res.statusCode).toBe(410);
      expect(sponsorStats.counts("s1")!.sponsors[ICA].surfaces.p1.live).toMatchObject({ opened: 1, fetched: 0 });
    });

    it("refuses an unknown surface, a made-up match and a coupon id that is no coupon", async () => {
      expect((await fetchCoupon({ stream: "s1", surface: "corner" })).statusCode).toBe(400);
      expect((await fetchCoupon({ stream: "nope", surface: "p1" })).statusCode).toBe(404);
      expect((await app.inject({ url: "/api/coupons/short" })).statusCode).toBe(404);
    });

    it("lists the offer for the player, with the last moment to fetch it", async () => {
      // The player is behind the PIN like every other piece of the match.
      expect((await app.inject({ url: "/api/sponsors?stream=s1" })).statusCode).toBe(401);
      const res = await app.inject({ url: "/api/sponsors?stream=s1", headers: { authorization: `Bearer ${createViewerToken()}` } });
      const [o] = res.json().offers;
      expect(o).toMatchObject({ sponsorId: ICA, text: "10 % på hela notan" });
      expect(Date.parse(o.endsAt) - Date.parse(o.fetchBefore)).toBe(FETCH_MARGIN_MS);
      expect(o).not.toHaveProperty("code");
    });

    it("lets the sponsor page give coupons of its own, counted as Sponsorsidan", async () => {
      const res = await fetchCoupon({ surface: "sponsor-page" });
      expect(res.statusCode).toBe(201);
      expect(res.json().coupon.match).toBeUndefined();
      const key = `sponsorsidan-${today.slice(0, 7)}`;
      expect(sponsorStats.counts(key)!.sponsors[ICA].surfaces["sponsor-page"].live).toMatchObject({ opened: 1, fetched: 1 });
    });
  });

  it("moves a coupon to the log a day after its end time, with no id", async () => {
    const store = new CouponStore(storage as never);
    const endsAt = later(-25 * HOUR);
    const old = await store.create({ sponsorId: ICA, sponsorName: "ICA", text: "10 %", endsAt, redeem: "staff", surface: "p2", mode: "live", match: { key: "m1", date: today, name: "Älta P12 – AIK" } });
    const fresh = await store.create({ sponsorId: ICA, sponsorName: "ICA", text: "10 %", endsAt: later(-HOUR), redeem: "staff", surface: "p2", mode: "live" });
    const moved = await sweepCoupons({ store, storage: storage as never, seasonStart: () => null, toClubDate: clubDate });
    expect(moved).toBe(1);
    expect(storage.files.has(couponKey(old.id))).toBe(false);
    expect(storage.files.has(couponKey(fresh.id))).toBe(true);
    const log = JSON.parse(storage.files.get(couponLogKey(seasonOf(today), ICA))!.body.toString());
    expect(log.rows).toEqual([{ text: "10 %", match: { key: "m1", name: "Älta P12 – AIK", date: today }, surface: "p2", mode: "live", fetchedAt: old.fetchedAt }]);
    expect(JSON.stringify(log)).not.toContain(old.id);
  });

  it("leaves the coupons alone when the log cannot be read", async () => {
    const store = new CouponStore(storage as never);
    const old = await store.create({ sponsorId: ICA, sponsorName: "ICA", text: "10 %", endsAt: later(-25 * HOUR), redeem: "staff", surface: "p2", mode: "live", match: { key: "m1", date: today } });
    storage.files.set(couponLogKey(seasonOf(today), ICA), { body: "{broken", type: "application/json" });
    expect(await sweepCoupons({ store, storage: storage as never, seasonStart: () => null, toClubDate: clubDate })).toBe(0);
    expect(storage.files.has(couponKey(old.id))).toBe(true);
  });

  it("keeps coupons in the shared state the routes use", () => {
    expect(coupons).toBeInstanceOf(CouponStore);
  });
});
