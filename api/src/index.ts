import "dotenv/config";
import Fastify from "fastify";
import cors from "@fastify/cors";
import rateLimit from "@fastify/rate-limit";

import { config, validateConfig } from "./config.js";
import { clubManifest, defaultHomeTeam, defaultAwayTeam } from "./club-config.js";
import { initServices, streamMeta, teams, guestSpaces, sponsors, sponsorQueue, sponsorStats, coupons, recordings } from "./state.js";
import { sweepCoupons } from "./coupon-log.js";
import { clubDate } from "./matches.js";
import { startGuestCleanup } from "./guest-cleanup.js";
import { restoreStreamMeta } from "./stream-meta-store.js";
import { RestreamerClient } from "./restreamer.js";
import { OscInstanceManager } from "./osc-manager.js";
import { MinioClient } from "./minio.js";

// Route plugins
import authRoutes from "./routes/auth-routes.js";
import streamRoutes, { recoverAfterRestart } from "./routes/streams.js";
import vodRoutes from "./routes/vod.js";
import adminRoutes from "./routes/admin.js";
import restreamerRoutes from "./routes/restreamer-routes.js";
import broadcastRoutes from "./routes/broadcast-routes.js";
import clipRoutes from "./routes/clip-routes.js";
import clubRoutes from "./routes/club-routes.js";
import mediaRoutes from "./routes/media.js";
import deviceRoutes from "./routes/device-routes.js";
import dvrRoutes from "./routes/dvr.js";
import liveRoutes from "./routes/live.js";
import webRoutes, { webDistDir } from "./routes/web.js";
import setupRoutes from "./routes/setup-routes.js";
import teamRoutes from "./routes/team-routes.js";
import matchRoutes from "./routes/match-routes.js";
import shareRoutes from "./routes/share-routes.js";
import { checkShareFilters } from "./share-image.js";
import guestAdminRoutes from "./routes/guest-admin-routes.js";
import guestRoutes from "./routes/guest-routes.js";
import offerRoutes from "./routes/offer-routes.js";
import recordingRoutes from "./routes/recording-routes.js";
import sponsorRoutes from "./routes/sponsor-routes.js";
import viewerRoutes from "./routes/viewer-routes.js";
import viewerAdminRoutes from "./routes/viewer-admin-routes.js";
import { healthStreamCount } from "./viewer-app/privacy.js";
import { viewerApp } from "./viewer-app/viewer-app.js";
import { Setup } from "./setup.js";
import { Branding } from "./club-branding.js";
import { VERSION } from "./version.js";
import { startLivePictures } from "./match-images.js";
import { startPendingClips } from "./late-clips.js";
import { backfillTeams } from "./team-backfill.js";

// --- Validate required env vars (exits on failure) ---
validateConfig();

// --- Log the installation's identity (no secrets) ---
console.log(
  `${clubManifest.name} — tenant: ${config.OSC_TENANT}, Restreamer (until OSC reports its address): ${config.RESTREAMER_URL}`
);

// --- Create service instances ---

const restreamer = new RestreamerClient(config.RESTREAMER_URL, config.OSC_RESTREAMER_TOKEN, "");
const minio = new MinioClient(config.MINIO_ENDPOINT, config.MINIO_ACCESS_KEY, config.MINIO_SECRET_KEY);
const oscManager = new OscInstanceManager({
  instanceName: config.OSC_INSTANCE_NAME,
  personalAccessToken: config.OSC_RESTREAMER_TOKEN,
  gracePeriodMs: config.RESTREAMER_GRACE_PERIOD_MS,
  ...(config.RESTREAMER_FIXED && { fixed: { url: config.RESTREAMER_URL, rtmpHost: config.RESTREAMER_FIXED_RTMP_HOST } }),
  logger: undefined as unknown as { info: (...args: unknown[]) => void; error: (...args: unknown[]) => void },
  s3Config: {
    endpoint: config.MINIO_ENDPOINT.replace(/^https?:\/\//, ""),
    accessKeyId: config.MINIO_ACCESS_KEY,
    secretAccessKey: config.MINIO_SECRET_KEY,
    bucket: config.MINIO_RECORDINGS_BUCKET,
  },
  onInstanceReady: (info) => {
    restreamer.useInstanceUrl(info.url);
    restreamer.rtmpHost = info.rtmpHost;
  },
});

// --- Expose services to route modules ---
initServices(restreamer, minio, oscManager);

const setup = new Setup(minio, config.SETUP_CODE);
const branding = new Branding(minio);

// --- Fastify setup ---

const app = Fastify({ logger: true });

// Patch logger into oscManager (needs app.log which is only available after Fastify creation)
(oscManager as unknown as { log: unknown }).log = app.log;

// Allowed origins: the configured public site, any extra CORS_ORIGINS, and
// localhost for development.  An installation that sets neither is reachable
// from localhost only, which is a safe default rather than a silent wildcard.
const allowedOrigins: (string | RegExp)[] = [
  ...(config.PUBLIC_SITE_URL ? [config.PUBLIC_SITE_URL] : []),
  ...config.CORS_ORIGINS,
  /^https?:\/\/localhost(:\d+)?$/,
  /^https?:\/\/127\.0\.0\.1(:\d+)?$/,
];

await app.register(cors, {
  origin: allowedOrigins,
  methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
});
await app.register(rateLimit, { global: false });

// --- Register route plugins ---
await app.register(authRoutes);
await app.register(streamRoutes);
await app.register(vodRoutes);
await app.register(adminRoutes);
await app.register(restreamerRoutes);
await app.register(broadcastRoutes);
await app.register(clipRoutes);
await app.register(clubRoutes, { branding });
await app.register(mediaRoutes);
await app.register(deviceRoutes);
await app.register(dvrRoutes);
await app.register(liveRoutes);
await app.register(setupRoutes, { setup });
await app.register(teamRoutes);
await app.register(matchRoutes);
await app.register(guestAdminRoutes);
await app.register(guestRoutes);
await app.register(sponsorRoutes);
await app.register(offerRoutes);
await app.register(recordingRoutes);
await app.register(viewerRoutes, { prefix: "/api/viewer/v1", logLevel: "warn" });
await app.register(viewerAdminRoutes, { prefix: "/api/viewer-admin" });

const webRoot = webDistDir();
await app.register(shareRoutes, { branding, webRoot });
// Warns in the log if the bundled ffmpeg cannot draw the share picture (#195).
void checkShareFilters();
if (webRoot) {
  await app.register(webRoutes, { root: webRoot });
  console.log(`Serving the website from ${webRoot}`);
} else {
  console.log("No built website found — serving the API only");
}

// --- Health check ---
app.get("/health", async (request) => {
  const restreamerState = oscManager.getState();
  const minioReachable = await minio
    .readVodIndex()
    .then(() => true)
    .catch(() => false);

  return {
    status: "ok",
    version: VERSION,
    // What this backend can do, so a newer camera app knows what to offer.
    // "guest-spaces": a clip can go to the opponent's guest space (#50).
    // "late-clips": a highlight, pause or result may arrive late (#267, #268).
    // "match-resume": a camera can go back to its match, and what it films is
    // one film (#261, #264).
    // "recordings": a camera's local recording can be uploaded (#285).
    features: ["guest-spaces", "late-clips", "match-resume", "recordings"],
    components: {
      restreamer: restreamerState,
      minio: minioReachable ? "ok" : "unreachable",
    },
    // Open to anyone, so without the matches that are only for the invited
    activeStreams: healthStreamCount(oscManager.getActiveStreamCount(), request.headers["x-api-key"]),
    // Resident memory of this process, for the capacity test (ABL-051)
    memoryMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
    uptime: process.uptime(),
  };
});

// --- Token cleanup timer ---

// --- Startup ---

// Ensure MinIO recordings bucket exists
try {
  await minio.ensureBucket();
  console.log("MinIO recordings bucket ready");
} catch (err) {
  console.error("Failed to initialize MinIO bucket (VOD will be unavailable):", err);
}

// Restore the PINs chosen at first-run setup, or open setup.  Before listening,
// so no request is ever answered with the wrong PINs.
try {
  await setup.load();
  if (setup.isRequired()) console.log("Waiting for first-run setup — open the website with the setup code");
} catch (err) {
  // Storage unreachable: keep setup closed rather than guess.  Admin stays
  // locked (no PIN) until storage is back and the process restarts.
  console.error("Could not read setup state:", err);
}

// The look the club chose in the admin view. Without it the environment's
// values stand, which is a fine way to fail.
try {
  await branding.load();
} catch (err) {
  console.error("Could not read club branding:", err);
}

// Teams named on recordings made before the registry join it, once (ABL-048).
// In the background: nothing waits for it, and a failure is tried again next start.
backfillTeams(minio, teams, [defaultHomeTeam, defaultAwayTeam])
  .then((added) => { if (added > 0) console.log(`Added ${added} team(s) from earlier recordings to the registry`); })
  .catch((err) => console.error("Could not add teams from earlier recordings:", err));

// Guest spaces are deleted 14 days after their match (#52): now, then hourly.
startGuestCleanup(guestSpaces, minio, {
  info: (msg) => app.log.info(msg),
  error: (obj, msg) => app.log.error(obj, msg),
});

// The sponsors are read before the first request, so code that cannot wait,
// like the share image, has them at once (#123). Without them no sponsor is
// shown, which is a fine way to fail.
try {
  await sponsors.ready();
} catch (err) {
  console.error("Could not read the sponsors:", err);
}

// What viewers saw of the sponsors is saved every five minutes, when a stream
// stops, and below when the platform stops this process (#139).
sponsorStats.start();

// A coupon is kept until 24 hours after its end time, then it becomes a row
// in the coupon log (#221): now, then hourly.
{
  const sweep = () => sweepCoupons({
    store: coupons,
    storage: minio,
    seasonStart: () => sponsors.snapshot().seasonStart,
    toClubDate: clubDate,
  }).then((n) => { if (n > 0) app.log.info(`Moved ${n} coupon(s) to the coupon log`); })
    .catch((err) => app.log.warn(err, "Could not sweep the coupons"));
  sweep();
  setInterval(sweep, 60 * 60 * 1000).unref?.();
}

// A sponsor clip cut off by the last restart is marked failed; queued ones are
// transcoded now (#92). In the background, like the rest of start-up's chores.
sponsorQueue.resume().catch((err) => console.error("Could not resume sponsor clips:", err));

// The cameras' local recordings: go on where the last process stopped, and
// delete what has been kept long enough, now and every hour (#289, #295).
recordings.start();

// Start background health polling for Restreamer
oscManager.startBackgroundPolling();

// A picture of each live stream about once a minute, for its card (ABL-045)
startLivePictures(app.log);

// Highlights waiting for their picture are tried again while their stream is on (#267)
startPendingClips(app.log);

// --- Recover streams that were running when this process last stopped ---
//
// A redeploy or crash during a match used to leave the segments in storage with
// nothing that knew how to assemble them. Metadata and each part's timeline are
// checkpointed, so both the stitching and the collection can carry on.
try {
  const restored = await restoreStreamMeta(minio, app.log);
  await Promise.all(restored.map(async (streamId) => {
    const meta = streamMeta.get(streamId);
    if (!meta) return;
    if (meta.pausedAt) {
      // A paused stream resumes on request. Count it, so the instance it is
      // waiting on is not shut down as idle.
      oscManager.streamPaused();
      return;
    }

    await recoverAfterRestart(streamId, meta, app.log);
  }));
} catch (err) {
  app.log.error(err, "Stream recovery failed — previous recordings may need manual stitching");
}

// Stopped by the platform (a redeploy, an update): save the sponsor counts
// first, best effort. A few seconds at most, then exit as SIGTERM would.
process.once("SIGTERM", () => {
  const giveUp = new Promise((resolve) => setTimeout(resolve, 5000).unref());
  Promise.race([sponsorStats.flush(), giveUp])
    .catch((err) => console.error("Could not save the sponsor counts:", err))
    .finally(() => process.exit(0));
});

try {
  await app.listen({ port: config.PORT, host: "0.0.0.0" });
  console.log(`Courtside API running on port ${config.PORT}`);
  // Only now: the central looks the address up when it hears of it
  if (config.SPORTALONG_URL) viewerApp().start(app.log);
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
