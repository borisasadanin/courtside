/**
 * Offers, coupons and sponsor pages (#202).
 *
 * Admin, behind the admin PIN:
 *
 *   PUT    /api/admin/sponsorship/sponsors/:id/offer          create or change the offer (#206)
 *   DELETE /api/admin/sponsorship/sponsors/:id/offer          switch it off
 *   PUT    /api/admin/sponsorship/sponsors/:id/offer-addon    once (500 kr) or month (1 000 kr) (#204)
 *   DELETE /api/admin/sponsorship/sponsors/:id/offer-addon
 *   PATCH  /api/admin/sponsorship/sponsors/:id/page           about, address, hours, contact, clips (#223)
 *   POST   /api/admin/sponsorship/sponsors/:id/page/images    a picture as a data URL (#224)
 *   PUT    /api/admin/sponsorship/sponsors/:id/page/images/order
 *   DELETE /api/admin/sponsorship/sponsors/:id/page/images/:imageId
 *
 * Public, without the viewer PIN: whoever scans the QR code on the TV has
 * not signed in on the phone (#208).
 *
 *   POST   /api/offers/:sponsorId/coupons   fetch a coupon, or get the one this browser has
 *   GET    /api/coupons/:id                 the coupon page's coupon
 *   POST   /api/coupons/:id/redeem          the shop's staff redeems it (#209)
 *   GET    /api/sponsor-pages/:id           a sponsor's page (#223)
 *   GET    /api/sponsor-pages/:id/images/:imageId
 *   POST   /api/sponsor-pages/:id/events    a clip on the page started, ended or played with sound (#227)
 */
import crypto from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { requireAdminAuth } from "../auth.js";
import { coupons, sponsors, sponsorStats, streamMeta } from "../state.js";
import { clubDate } from "../matches.js";
import { ownTeamOf, type SponsorContext } from "../own-team.js";
import { appliesTo, sponsorLogoUrl } from "../sponsor-surfaces.js";
import { offerAllowed, offerFetchable, type FetchContext, type OfferInput, type PublicOffer } from "../offers.js";
import { COUPON_ID, CouponError, isExpired, isOfferSurface, type Coupon, type OfferSurface } from "../coupons.js";
import { MAX_PAGE_IMAGES, MAX_PAGE_IMAGE_BYTES, pageHasContent, type PageInput } from "../sponsor-page.js";
import { scalePageImage } from "../sponsor-logo.js";
import { SponsorError, type Sponsor, type SponsorSettings } from "../sponsors.js";
import { STAT_KINDS, type MatchInfo, type StatKind, type StatMode } from "../sponsor-stats.js";
import { isValidViewerId } from "../viewer-tracking.js";
import { isHiddenContext, statsMatchOf } from "./sponsor-routes.js";
import { NOTHING, type Hidden } from "../viewer-app/privacy.js";
import { hiddenFrom } from "../viewer-app/sight.js";

const ID = /^[a-f0-9]{12}$/;
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"];

function fail(reply: FastifyReply, err: unknown) {
  if (err instanceof SponsorError) return reply.code(err.status).send({ ...err.details, error: err.message });
  if (err instanceof CouponError) return reply.code(err.status).send({ error: err.message, code: err.code });
  throw err;
}

/** The viewer's match, stream or replay from a body or a query. */
function contextOf(q: { match?: unknown; stream?: unknown; vod?: unknown }): SponsorContext {
  const ok = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(v);
  return {
    ...(ok(q.match) && { matchId: q.match }),
    ...(ok(q.stream) && { streamId: q.stream }),
    ...(ok(q.vod) && { vodId: q.vod }),
  };
}

/**
 * The sponsor page is no match, but its counts need one: a key per month,
 * "sponsorsidan-2026-11", named Sponsorsidan in the report (#228).
 */
export function pageMatchInfo(today = clubDate()): MatchInfo {
  return { key: `sponsorsidan-${today.slice(0, 7)}`, date: `${today.slice(0, 7)}-01`, homeTeam: "Sponsorsidan" };
}

/** Where a coupon is asked for, worked out from the context. Null when the match does not exist. */
async function placeOf(ctx: SponsorContext, surface: OfferSurface): Promise<{ fetch: FetchContext; info: MatchInfo; mode: StatMode } | null> {
  const today = clubDate();
  if (surface === "sponsor-page") return { fetch: { place: "page", today }, info: pageMatchInfo(today), mode: "live" };
  const info = await statsMatchOf(ctx);
  if (!info) return null;
  if (ctx.streamId) {
    const meta = streamMeta.get(ctx.streamId);
    return { fetch: { place: "live", matchDate: info.date, stoppedAt: meta?.stoppedAt, today }, info, mode: "live" };
  }
  if (ctx.vodId) return { fetch: { place: "replay", matchDate: info.date, today }, info, mode: "replay" };
  // A match without a stream: the waiting screen before it starts, or a
  // stream of it that is running or has just stopped.
  const streams = [...streamMeta.values()].filter((m) => m.matchId === ctx.matchId);
  const running = streams.find((m) => !m.stoppedAt);
  const last = streams.sort((a, b) => (b.stoppedAt ?? "").localeCompare(a.stoppedAt ?? ""))[0];
  return {
    fetch: { place: "live", matchDate: info.date, stoppedAt: running ? undefined : last?.stoppedAt, today },
    info,
    mode: "live",
  };
}

function matchName(info: MatchInfo): string | undefined {
  if (info.homeTeam && info.awayTeam) return `${info.homeTeam} – ${info.awayTeam}`;
  return info.homeTeam ?? info.awayTeam;
}

/** The offers that can be fetched in this match now, for the player (#216). */
export async function publicOffersFor(ctx: SponsorContext, settings: SponsorSettings, teamId: string | null): Promise<PublicOffer[]> {
  if (!settings.sponsors.some((x) => x.offer?.active)) return [];
  const place = await placeOf(ctx, "end");
  if (!place) return [];
  const out: PublicOffer[] = [];
  const priority = new Map(settings.packages.map((p) => [p.id, p.priority]));
  const candidates = settings.sponsors
    .map((sponsor, order) => ({ sponsor, order, scope: appliesTo(sponsor, teamId) }))
    .filter((x) => x.scope && x.sponsor.offer?.active)
    .sort((a, b) =>
      (a.scope === b.scope ? 0 : a.scope === "team" ? -1 : 1) ||
      (priority.get(a.sponsor.packageId) ?? Infinity) - (priority.get(b.sponsor.packageId) ?? Infinity) ||
      a.order - b.order);
  for (const { sponsor } of candidates) {
    const verdict = offerFetchable(settings, sponsor, place.fetch);
    if (!verdict.ok) continue;
    const logoUrl = sponsorLogoUrl(sponsor);
    out.push({
      sponsorId: sponsor.id,
      name: sponsor.name,
      ...(logoUrl && { logoUrl }),
      text: sponsor.offer!.text,
      fetchBefore: verdict.fetchBefore,
      endsAt: sponsor.offer!.endsAt,
    });
  }
  return out;
}

/** A coupon as its page shows it. */
function presentCoupon(c: Coupon, sponsor: Sponsor | undefined, hidden: Hidden = NOTHING) {
  const logoUrl = sponsor ? sponsorLogoUrl(sponsor) : undefined;
  return {
    id: c.id,
    sponsor: {
      id: c.sponsorId,
      name: sponsor?.name ?? c.sponsorName,
      ...(logoUrl && { logoUrl }),
      ...(sponsor?.url && { url: sponsor.url }),
      ...(sponsor?.active && pageHasContent(sponsor.page) && { pageUrl: `/sponsor/${c.sponsorId}` }),
    },
    text: c.text,
    ...(c.code && { code: c.code }),
    ...(c.url && { url: c.url }),
    endsAt: c.endsAt,
    redeem: c.redeem,
    ...(c.match && { match: { name: hidden.of(c.match) ? null : c.match.name ?? null, date: c.match.date } }),
    fetchedAt: c.fetchedAt,
    ...(c.redeemedAt && { redeemedAt: c.redeemedAt }),
    expired: isExpired(c),
    // The page counts down against the server's clock, not the phone's.
    now: new Date().toISOString(),
  };
}

/** Rate-limit by address, hashed: the coupon routes have no viewer id. */
function ipKey(request: FastifyRequest): string {
  return `ip:${crypto.createHash("sha256").update(request.ip).digest("hex").slice(0, 16)}`;
}

/** A sponsor page picture as a data URL: PNG, JPEG or WebP, at most 2 MB. */
function decodeImage(dataUrl: unknown): Buffer | string {
  const match = typeof dataUrl === "string" ? /^data:([a-z/]+);base64,(.+)$/.exec(dataUrl) : null;
  if (!match || !IMAGE_TYPES.includes(match[1])) return "Bilden ska vara PNG, JPG eller WebP.";
  const bytes = Buffer.from(match[2], "base64");
  if (bytes.length === 0) return "Bilden är tom.";
  if (bytes.length > MAX_PAGE_IMAGE_BYTES) return "Bilden är för stor (max 2 MB).";
  return bytes;
}

/** A sponsor as the admin sees it after a change: what offers it may give, too. */
async function adminSponsor(x: Sponsor) {
  const s = await sponsors.readAll();
  const { logoType: _type, ...rest } = x;
  const logoUrl = sponsorLogoUrl(x);
  return {
    ...rest,
    ...(logoUrl && { logoUrl }),
    clipCount: s.clips.filter((c) => c.sponsorId === x.id).length,
    offerRules: offerAllowed(s, x),
  };
}

export default async function offerRoutes(app: FastifyInstance): Promise<void> {
  // --- Admin: offers (#206) ---

  app.put<{ Params: { id: string }; Body: OfferInput | undefined }>("/api/admin/sponsorship/sponsors/:id/offer", async (request, reply) => {
    if (!requireAdminAuth(request, reply)) return;
    try {
      return { sponsor: await adminSponsor(await sponsors.setOffer(request.params.id, request.body ?? {})) };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.delete<{ Params: { id: string } }>("/api/admin/sponsorship/sponsors/:id/offer", async (request, reply) => {
    if (!requireAdminAuth(request, reply)) return;
    try {
      return { sponsor: await adminSponsor(await sponsors.switchOfferOff(request.params.id)) };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.put<{ Params: { id: string }; Body: { kind?: unknown; from?: unknown } | undefined }>(
    "/api/admin/sponsorship/sponsors/:id/offer-addon",
    async (request, reply) => {
      if (!requireAdminAuth(request, reply)) return;
      try {
        return { sponsor: await adminSponsor(await sponsors.setOfferAddon(request.params.id, request.body ?? {})) };
      } catch (err) {
        return fail(reply, err);
      }
    },
  );

  app.delete<{ Params: { id: string } }>("/api/admin/sponsorship/sponsors/:id/offer-addon", async (request, reply) => {
    if (!requireAdminAuth(request, reply)) return;
    try {
      return { sponsor: await adminSponsor(await sponsors.setOfferAddon(request.params.id, null)) };
    } catch (err) {
      return fail(reply, err);
    }
  });

  // --- Admin: the sponsor page (#223, #224) ---

  app.patch<{ Params: { id: string }; Body: PageInput | undefined }>("/api/admin/sponsorship/sponsors/:id/page", async (request, reply) => {
    if (!requireAdminAuth(request, reply)) return;
    try {
      return { sponsor: await adminSponsor(await sponsors.setPage(request.params.id, request.body ?? {})) };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { id: string }; Body: { dataUrl?: unknown } | undefined }>(
    "/api/admin/sponsorship/sponsors/:id/page/images",
    { bodyLimit: 4 * 1024 * 1024 },
    async (request, reply) => {
      if (!requireAdminAuth(request, reply)) return;
      try {
        if (!(await sponsors.getSponsor(request.params.id))) return reply.code(404).send({ error: "Sponsorn finns inte." });
        const bytes = decodeImage(request.body?.dataUrl);
        if (typeof bytes === "string") return reply.code(400).send({ error: bytes });
        let jpeg: Buffer;
        try {
          jpeg = await scalePageImage(bytes);
        } catch {
          return reply.code(400).send({ error: "Bilden gick inte att läsa. Välj en PNG, JPG eller WebP." });
        }
        const changed = await sponsors.addPageImage(request.params.id, jpeg, "image/jpeg", MAX_PAGE_IMAGES);
        return reply.code(201).send({ sponsor: await adminSponsor(changed) });
      } catch (err) {
        return fail(reply, err);
      }
    },
  );

  // Registered before /:imageId so "order" is not taken for a picture.
  app.put<{ Params: { id: string }; Body: { ids?: unknown } | undefined }>(
    "/api/admin/sponsorship/sponsors/:id/page/images/order",
    async (request, reply) => {
      if (!requireAdminAuth(request, reply)) return;
      try {
        return { sponsor: await adminSponsor(await sponsors.reorderPageImages(request.params.id, request.body?.ids)) };
      } catch (err) {
        return fail(reply, err);
      }
    },
  );

  app.delete<{ Params: { id: string; imageId: string } }>(
    "/api/admin/sponsorship/sponsors/:id/page/images/:imageId",
    async (request, reply) => {
      if (!requireAdminAuth(request, reply)) return;
      try {
        return { sponsor: await adminSponsor(await sponsors.removePageImage(request.params.id, request.params.imageId)) };
      } catch (err) {
        return fail(reply, err);
      }
    },
  );

  // --- Public: coupons (#208, #209) ---

  app.post<{ Params: { sponsorId: string }; Body: Record<string, unknown> | undefined }>(
    "/api/offers/:sponsorId/coupons",
    {
      bodyLimit: 2048,
      config: { rateLimit: { max: 30, timeWindow: "1 minute", keyGenerator: ipKey } },
    },
    async (request, reply) => {
      const { sponsorId } = request.params;
      const body = request.body ?? {};
      if (!ID.test(sponsorId)) return reply.code(404).send({ error: "Erbjudandet finns inte.", code: "not_found" });
      if (!isOfferSurface(body.surface)) return reply.code(400).send({ error: "Okänd plats.", code: "invalid_surface" });
      const surface = body.surface;

      const settings = await sponsors.readAll();
      const sponsor = settings.sponsors.find((x) => x.id === sponsorId);
      if (!sponsor?.offer) return reply.code(404).send({ error: "Erbjudandet finns inte.", code: "not_found" });

      const ctx = contextOf(body);
      if (surface !== "sponsor-page") {
        if (!ctx.matchId && !ctx.streamId && !ctx.vodId) return reply.code(400).send({ error: "Matchen saknas.", code: "no_match" });
        if (await isHiddenContext(request, ctx)) return reply.code(404).send({ error: "Matchen finns inte.", code: "unknown_match" });
        if (!appliesTo(sponsor, await ownTeamOf(ctx))) return reply.code(404).send({ error: "Erbjudandet finns inte.", code: "not_found" });
      }
      const place = await placeOf(ctx, surface);
      if (!place) return reply.code(404).send({ error: "Matchen finns inte.", code: "unknown_match" });

      // Every scan and tap is counted, whether or not a coupon can be had (#220).
      sponsorStats.countCoupon(place.info, { sponsorId, surface, mode: place.mode, kind: "opened" });

      // The coupon this browser already has for the same offer comes back (#213).
      if (typeof body.have === "string" && COUPON_ID.test(body.have)) {
        const had = await coupons.get(body.have);
        if (had && had.sponsorId === sponsorId && had.endsAt === sponsor.offer.endsAt && !had.redeemedAt && !isExpired(had)) {
          return reply.send({ coupon: presentCoupon(had, sponsor, await hiddenFrom(request)), reused: true });
        }
      }

      const verdict = offerFetchable(settings, sponsor, place.fetch);
      if (!verdict.ok) return reply.code(410).send({ error: verdict.reason, code: "not_fetchable", sponsor: { name: sponsor.name, ...(sponsor.url && { url: sponsor.url }) } });

      const offer = sponsor.offer;
      const name = surface === "sponsor-page" ? undefined : matchName(place.info);
      const coupon = await coupons.create({
        sponsorId,
        sponsorName: sponsor.name,
        text: offer.text,
        ...(offer.code && { code: offer.code }),
        ...(offer.url && { url: offer.url }),
        endsAt: offer.endsAt,
        redeem: offer.redeem,
        ...(surface !== "sponsor-page" && { match: { ...place.info, ...(name && { name }) } }),
        surface,
        mode: place.mode,
      });
      sponsorStats.countCoupon(place.info, { sponsorId, surface, mode: place.mode, kind: "fetched" });
      return reply.code(201).send({ coupon: presentCoupon(coupon, sponsor) });
    },
  );

  app.get<{ Params: { id: string } }>("/api/coupons/:id", async (request, reply) => {
    const c = COUPON_ID.test(request.params.id) ? await coupons.get(request.params.id) : null;
    if (!c) return reply.code(404).send({ error: "Kupongen finns inte.", code: "not_found" });
    const sponsor = (await sponsors.getSponsor(c.sponsorId)) ?? undefined;
    return reply.header("Cache-Control", "no-store").send({ coupon: presentCoupon(c, sponsor, await hiddenFrom(request)) });
  });

  app.post<{ Params: { id: string } }>(
    "/api/coupons/:id/redeem",
    { config: { rateLimit: { max: 30, timeWindow: "1 minute", keyGenerator: ipKey } } },
    async (request, reply) => {
      if (!COUPON_ID.test(request.params.id)) return reply.code(404).send({ error: "Kupongen finns inte.", code: "not_found" });
      try {
        const c = await coupons.markRedeemed(request.params.id);
        const { name: _name, ...matchInfo } = c.match ?? { key: "", date: "" };
        const info: MatchInfo = c.match
          ? matchInfo
          : pageMatchInfo(c.fetchedAt ? clubDate(new Date(c.fetchedAt)) : clubDate());
        sponsorStats.countCoupon(info, { sponsorId: c.sponsorId, surface: c.surface, mode: c.mode, kind: "redeemed" });
        const sponsor = (await sponsors.getSponsor(c.sponsorId)) ?? undefined;
        return { coupon: presentCoupon(c, sponsor, await hiddenFrom(request)) };
      } catch (err) {
        return fail(reply, err);
      }
    },
  );

  // --- Public: the sponsor page (#223–#228) ---

  app.get<{ Params: { id: string } }>("/api/sponsor-pages/:id", async (request, reply) => {
    if (!ID.test(request.params.id)) return reply.code(404).send({ error: "Sidan finns inte." });
    const settings = await sponsors.readAll();
    const sponsor = settings.sponsors.find((x) => x.id === request.params.id);
    if (!sponsor || !sponsor.active) return reply.code(404).send({ error: "Sidan finns inte." });
    const page = sponsor.page ?? { images: [], clipIds: [] };
    const logoUrl = sponsorLogoUrl(sponsor);
    const ready = new Map(settings.clips.filter((c) => c.status === "ready").map((c) => [c.id, c]));
    const offer = offerFetchable(settings, sponsor, { place: "page", today: clubDate() });
    const { images, clipIds, ...text } = page;
    return reply.header("Cache-Control", "no-cache").send({
      sponsor: { id: sponsor.id, name: sponsor.name, ...(logoUrl && { logoUrl }), ...(sponsor.url && { url: sponsor.url }) },
      page: text,
      images: images.map((i) => `/api/sponsor-pages/${sponsor.id}/images/${i.id}?v=${encodeURIComponent(i.updatedAt)}`),
      clips: clipIds.filter((id) => ready.has(id)).map((id) => ({
        id,
        durationSec: ready.get(id)!.durationSeconds,
        hlsUrl: `/api/sponsors/${id}/index.m3u8`,
      })),
      ...(offer.ok && {
        offer: { sponsorId: sponsor.id, name: sponsor.name, text: sponsor.offer!.text, fetchBefore: offer.fetchBefore, endsAt: sponsor.offer!.endsAt },
      }),
    });
  });

  app.get<{ Params: { id: string; imageId: string } }>("/api/sponsor-pages/:id/images/:imageId", async (request, reply) => {
    if (!ID.test(request.params.id) || !ID.test(request.params.imageId)) return reply.code(404).send({ error: "not_found" });
    const image = await sponsors.pageImage(request.params.id, request.params.imageId).catch(() => null);
    if (!image) return reply.code(404).send({ error: "not_found" });
    return reply.header("Content-Type", image.type).header("Cache-Control", "public, max-age=31536000, immutable").send(image.bytes);
  });

  // #227: the page's clips report what the viewer saw, like the player's, on
  // the surface sponsor-page. Public like the page; the viewer id comes in
  // the body and is never logged or answered with.
  app.post<{ Params: { id: string }; Body: Record<string, unknown> | undefined }>(
    "/api/sponsor-pages/:id/events",
    { bodyLimit: 1024, config: { rateLimit: { max: 60, timeWindow: "1 minute", keyGenerator: ipKey } } },
    async (request, reply) => {
      const { viewerId, clipId, kind } = request.body ?? {};
      if (!isValidViewerId(viewerId)) return reply.code(400).send({ error: "invalid_viewer" });
      if (!STAT_KINDS.includes(kind as StatKind) || kind === "seen") return reply.code(400).send({ error: "invalid_kind" });
      const sponsor = await sponsors.getSponsor(request.params.id);
      if (!sponsor?.active || typeof clipId !== "string" || !sponsor.page?.clipIds.includes(clipId)) {
        return reply.code(404).send({ error: "unknown_clip" });
      }
      sponsorStats.record(pageMatchInfo(), { viewerId, sponsorId: sponsor.id, surface: "sponsor-page", kind: kind as StatKind, mode: "live" });
      return reply.code(204).send();
    },
  );
}

/** Is this clip shown on an active sponsor's page? Then its files are public (#227). */
export async function isPageClip(clipId: string): Promise<boolean> {
  const s = await sponsors.readAll();
  return s.sponsors.some((x) => x.active && x.page?.clipIds.includes(clipId));
}
