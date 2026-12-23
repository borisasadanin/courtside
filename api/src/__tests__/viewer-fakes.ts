/** The fake platform with the viewer app switched on, and a central that answers what the test wants. */
import crypto from "node:crypto";
import rateLimit from "@fastify/rate-limit";
import { config } from "../config.js";
import { matches, streamMeta, teams } from "../state.js";
import dvrRoutes from "../routes/dvr.js";
import liveRoutes from "../routes/live.js";
import guestRoutes from "../routes/guest-routes.js";
import mediaRoutes from "../routes/media.js";
import offerRoutes from "../routes/offer-routes.js";
import shareRoutes from "../routes/share-routes.js";
import sponsorRoutes from "../routes/sponsor-routes.js";
import teamRoutes from "../routes/team-routes.js";
import viewerRoutes from "../routes/viewer-routes.js";
import viewerAdminRoutes from "../routes/viewer-admin-routes.js";
import { outputName } from "../viewer-app/secret-names.js";
import { viewerApp } from "../viewer-app/viewer-app.js";
import { ADMIN, Platform } from "./film-fakes.js";

export const CENTRAL = "https://central.example.com";
const FUTURE_MS = 10 * 24 * 60 * 60 * 1000;

export class ViewerPlatform extends Platform {
  /** What the central answers: a status, an http code, or null when it cannot be reached. */
  central: string | number | null = "approved";
  /** What has been sent to the central. */
  asked: { method: string; url: string; auth: string; body: Record<string, unknown> | null }[] = [];
  /** What has been asked of Restreamer. */
  fetched: string[] = [];

  protected async addRoutes(): Promise<void> {
    await this.app.register(rateLimit, { global: false });
    for (const routes of [dvrRoutes, liveRoutes, guestRoutes, mediaRoutes, offerRoutes, sponsorRoutes, teamRoutes]) await this.app.register(routes);
    await this.app.register(shareRoutes, { branding: { logo: async () => null, logoVersion: () => null } as never, webRoot: null });
    await this.app.register(viewerRoutes, { prefix: "/api/viewer/v1" });
    await this.app.register(viewerAdminRoutes, { prefix: "/api/viewer-admin" });
  }

  protected serve(url: string, init?: RequestInit): Response {
    if (url.startsWith(CENTRAL)) {
      this.asked.push({
        method: init?.method ?? "GET", url,
        auth: String((init?.headers as Record<string, string>).Authorization),
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      if (this.central === null) throw new Error("unreachable");
      if (typeof this.central === "number") return new Response("{}", { status: this.central });
      return Response.json({ status: this.central, confirmedAt: new Date().toISOString() });
    }
    this.fetched.push(url);
    return super.serve(url, init);
  }

  async start(at?: string): Promise<void> {
    // Pictures must come back as they were stored
    const pictures = new Map<string, Buffer>();
    const { uploadBuffer, downloadBuffer } = this.storage;
    this.storage.uploadBuffer = async (key, body) => {
      if (typeof body !== "string") pictures.set(key, body);
      await uploadBuffer(key, body);
    };
    this.storage.downloadBuffer = async (key) => {
      const picture = this.storage.files.has(key) && pictures.get(key);
      return picture ? Buffer.from(picture) : downloadBuffer(key);
    };
    Object.assign(config, { SPORTALONG_URL: CENTRAL });
    await super.start(at);
    await viewerApp().central.register();
  }

  async stop(): Promise<void> {
    await super.stop();
    Object.assign(config, { SPORTALONG_URL: "" });
  }

  // --- The club ---

  admin(method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", path: string, body?: object, headers: Record<string, string> = ADMIN) {
    return this.call(method, `/api/viewer-admin${path}`, body, headers);
  }

  async team(name: string, own = true): Promise<string> {
    return (await teams.ensure(name, { own }))!.id;
  }

  /** A team that may be watched with an invitation, a match it may show, and an invitation to it. */
  async open(body: object, headers?: Record<string, string>) { return super.open(body, headers); }
  async openTeam({ team = "Hemmalaget", opponent = "Gästerna" } = {}) {
    const teamId = await this.team(team);
    const match = await matches.create({ date: "2026-12-12", time: "14:00", ownTeamName: team, opponentName: opponent });
    await this.admin("PUT", "/settings", { invitationModel: "guest" });
    await this.admin("PUT", `/teams/${teamId}/access`, { viewerAccess: "invitation" });
    await this.admin("PUT", `/matches/${match.id}/sharing`, { viewerSharing: "allowed" });
    const invitation = await this.invite(teamId);
    return { teamId, matchId: match.id, opponentId: match.opponent.id, ...invitation };
  }

  async invite(teamId: string, ms = FUTURE_MS): Promise<{ invitationId: string; secret: string }> {
    const { body } = await this.admin("POST", `/teams/${teamId}/invitations`, { expiresAt: this.iso(ms) });
    const [, , invitationId, secret] = String(body.link).split("#")[1].split(".");
    return { invitationId, secret };
  }

  // --- The phone ---

  join(invitation: { invitationId: string; secret: string }) {
    const { invitationId, secret } = invitation;
    return this.call("POST", "/api/viewer/v1/join", { invitationId, secret }, {});
  }

  async phone(invitation: { invitationId: string; secret: string }) {
    const { body } = await this.join(invitation);
    return (path: string) => this.call("GET", `/api/viewer/v1${path}`, undefined, { authorization: `Bearer ${body.grant}` });
  }

  // --- The camera ---

  async broadcast(matchId: string | undefined, body: object = {}): Promise<string> {
    const res = await this.open({ name: "Match", ...(matchId && { matchId }), ...body });
    if (res.status >= 300) throw new Error(JSON.stringify(res.body));
    return res.body.id;
  }

  /** The camera sends, also where nothing collects it. */
  async send(id: string, seconds: number, { restart = false } = {}): Promise<void> {
    const { partNumber, secret } = streamMeta.get(id)!;
    const name = outputName(id, partNumber, secret);
    if (restart || !this.feeds.has(name)) this.feeds.set(name, { from: 0, names: [] });
    const feed = this.feeds.get(name)!;
    for (let s = 0; s < seconds; s += 2) {
      this.wait(2);
      feed.names.push(`${name}_${crypto.randomUUID().slice(0, 4)}_${feed.names.length}.ts`);
      await viewerApp().watch();
    }
    // The central has its say every half minute
    await viewerApp().central.register();
  }
}
