/**
 * The central that decides which clubs may be seen in the viewer app.
 *
 * It is told who we are at start and every thirty seconds, and answers whether
 * the club is approved. That answer is good for twelve minutes, so that ten
 * without the central (an update, a restart) go unnoticed, and only in memory:
 * a central that cannot be reached closes the viewer app, never anything else.
 * Nothing the club does for itself waits for it.
 */
import { config } from "../config.js";
import { clubManifest } from "../club-config.js";
import { VERSION } from "../version.js";
import type { Installation } from "./store.js";

export const CONTRACT = 1;
export const FEATURES = ["guest-invitations", "live-only", "covers"];

const EVERY_MS = 30_000;
const TIMEOUT_MS = 10_000;
export const VALID_MS = 12 * 60_000;

const STATUSES = ["pending", "changes_requested", "approved", "paused", "rejected", "closed"] as const;
type CentralStatus = (typeof STATUSES)[number];

interface Answer {
  status: CentralStatus;
  message: string | null;
  /** By our own clock. */
  at: number;
}

type Log = { info(msg: string): void; warn(obj: unknown, msg?: string): void };

export class Central {
  private answer: Answer | null = null;
  /** Why there is no answer, for the admin. */
  private trouble: string | null = null;
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;
  private log: Log = console;

  constructor(private readonly installation: () => Promise<Installation>) {}

  start(log: Log): void {
    this.log = log;
    const round = async () => {
      await this.register();
      if (!this.stopped) this.timer = setTimeout(() => void round(), EVERY_MS).unref();
    };
    void round();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }

  /** The website's address as the central wants it: scheme, host and port. */
  private address(): string | null {
    try {
      const url = new URL(config.PUBLIC_SITE_URL || config.SITE_ADDRESS);
      return /^https?:$/.test(url.protocol) ? url.origin : null;
    } catch {
      return null;
    }
  }

  /** One round. Never throws. */
  async register(): Promise<void> {
    const address = this.address();
    if (!address) {
      this.say("Klubbens webbadress är inte inställd (PUBLIC_SITE_URL eller SITE_ADDRESS). Därför kan klubben inte anmälas till SportAlong.");
      return;
    }
    try {
      const { id, secret } = await this.installation();
      const res = await this.send("PUT", id, secret, {
        name: clubManifest.name,
        address,
        contact: clubManifest.privacy.contact ?? "",
        version: VERSION,
        contract: CONTRACT,
        features: FEATURES,
      });
      if (res.status === 410) {
        this.answer = { status: "closed", message: null, at: Date.now() };
        this.trouble = null;
        return;
      }
      if (res.status !== 200) {
        this.say(res.status === 401
          ? "SportAlong känner inte igen klubbens anslutning."
          : `SportAlong tog inte emot anmälan (${res.status}).`);
        // A refusal is an answer: what was said before it no longer stands.
        if (res.status === 401) this.answer = null;
        return;
      }
      const body = (await res.json()) as { status?: unknown; message?: unknown };
      if (!STATUSES.includes(body.status as CentralStatus)) throw new Error("unknown status");
      const status = body.status as CentralStatus;
      if (this.answer?.status !== status) this.log.info(`SportAlong: the club is ${status}`);
      this.answer = { status, message: typeof body.message === "string" && body.message ? body.message : null, at: Date.now() };
      this.trouble = null;
    } catch (err) {
      this.say("SportAlong går inte att nå just nu. Nytt försök görs om en halv minut.", err);
    }
  }

  private send(method: "PUT" | "DELETE", id: string, secret: string, body?: object): Promise<Response> {
    return fetch(`${config.SPORTALONG_URL}/v1/installations/${id}`, {
      method,
      headers: { Authorization: `Bearer ${secret}`, ...(body && { "Content-Type": "application/json" }) },
      ...(body && { body: JSON.stringify(body) }),
      // The secret goes to the central, not to wherever it might point.
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  }

  private say(trouble: string, err?: unknown): void {
    if (this.trouble !== trouble) this.log.warn({ reason: err instanceof Error ? err.message : undefined }, `SportAlong: ${trouble}`);
    this.trouble = trouble;
  }

  /** The last answer, while it is recent enough to go by. */
  private current(): Answer | null {
    return this.answer && Math.abs(Date.now() - this.answer.at) <= VALID_MS ? this.answer : null;
  }

  /** "unknown" is no approval either, but one that may come back by itself. */
  approval(): "approved" | "refused" | "unknown" {
    const answer = this.current();
    if (!answer) return "unknown";
    return answer.status === "approved" ? "approved" : "refused";
  }

  /** For the club's own page. */
  view(): { status: CentralStatus | null; message: string | null; confirmedAt: string | null } {
    const answer = this.current();
    return {
      status: answer?.status ?? null,
      message: answer ? answer.message : this.trouble,
      confirmedAt: this.answer ? new Date(this.answer.at).toISOString() : null,
    };
  }

  /** The installation is being removed: say so, once, and stop registering. Best effort. */
  async withdraw(): Promise<void> {
    this.stop();
    try {
      const { id, secret } = await this.installation();
      await this.send("DELETE", id, secret);
    } catch (err) {
      this.log.warn({ reason: err instanceof Error ? err.message : undefined }, "SportAlong: could not say that the installation is removed");
    }
    this.answer = null;
  }
}
