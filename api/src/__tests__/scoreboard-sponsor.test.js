import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../web/modules/auth.js", () => ({ authHeaders: () => ({}) }));
vi.mock("../../../web/modules/config.js", () => ({ CONFIG: { API_URL: "https://courtside.test" } }));
vi.mock("../../../web/modules/sponsors.js", () => ({ fetchSurfaces: vi.fn(), isSponsorReelPlaying: vi.fn() }));
vi.mock("../../../web/modules/state.js", () => ({ dom: {}, state: { currentStatus: "live" } }));
vi.mock("../../../web/modules/viewer-id.js", () => ({ getViewerId: () => "viewer-id" }));

import { fetchSurfaces } from "../../../web/modules/sponsors.js";
import { dom, state } from "../../../web/modules/state.js";
import { watchScoreboardSponsor } from "../../../web/modules/scoreboard-sponsor.js";

const selected = { id: "sponsor", name: "ICA", logoUrl: "/api/sponsor-logos/sponsor", accent: "#123456", variant: "premium" };
const response = { surfaces: { scoreboard: [selected] } };
const page = Object.assign(new EventTarget(), { hidden: false });
const box = { width: 100, height: 20, top: 0, left: 0, bottom: 20, right: 100 };
let row;
let img;
let watcher;
let onChange;
let send;

describe("measuring the result sponsor in the player", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetAllMocks();
    page.hidden = false;
    vi.stubGlobal("document", page);
    vi.stubGlobal("window", { innerWidth: 640, innerHeight: 480, location: { href: "https://courtside.test/live" } });
    vi.stubGlobal("getComputedStyle", (el) => ({ display: el.hidden ? "none" : "block", visibility: "visible", opacity: el.opacity ?? "1" }));
    send = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", send);
    fetchSurfaces.mockResolvedValue(response);
    state.currentStatus = "live";
    state.isVodMode = false;
    state.isPlayingHighlights = false;
    Object.assign(dom, {
      video: new EventTarget(),
      wrapper: { classList: { contains: () => false }, getRootNode: () => page },
      overlay: { classList: { contains: () => true } },
    });
    const shadow = { host: { parentElement: dom.wrapper } };
    img = { complete: true, naturalWidth: 100, src: "https://courtside.test/api/sponsor-logos/sponsor", getAttribute: () => selected.logoUrl };
    row = Object.assign(new EventTarget(), {
      hidden: false, isConnected: true, querySelector: () => img, getBoundingClientRect: () => box,
      getRootNode: () => shadow,
    });
    onChange = vi.fn((sponsor) => watcher.setRow(sponsor ? row : null));
  });

  afterEach(() => {
    watcher?.dispose();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  const advance = (ms) => vi.advanceTimersByTimeAsync(ms);

  it("requires ten uninterrupted seconds of a readable row inside the graphic's shadow DOM", async () => {
    watcher = watchScoreboardSponsor({ stream: "live-1" }, onChange);
    await advance(9000);
    expect(onChange).toHaveBeenCalledWith({ ...selected, logoUrl: img.src });
    expect(send).not.toHaveBeenCalled();
    row.hidden = true;
    await advance(250);
    row.hidden = false;
    await advance(9000);
    expect(send).not.toHaveBeenCalled();
    await advance(1250);
    expect(send).toHaveBeenCalledTimes(1);
    expect(JSON.parse(send.mock.calls[0][1].body)).toMatchObject({
      stream: "live-1", sponsorId: "sponsor", kind: "seen", surface: "scoreboard", mode: "live",
    });

    // Reattaching when the score updates or switching the row off and back does not add a view.
    for (let i = 0; i < 2; i++) {
      watcher.setRow(null);
      watcher.setRow(row);
      await advance(11000);
    }
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("counts across a format change using the same loaded row", async () => {
    watcher = watchScoreboardSponsor({ stream: "live-1" }, onChange);
    await advance(5000);
    expect(send).not.toHaveBeenCalled();
    await advance(1000);
    watcher.setRow(row);
    await advance(4000);
    expect(send).toHaveBeenCalledTimes(1);
    await advance(11000);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it.each(["opacity", "display"])("restarts when animation hides the row via %s", async (property) => {
    watcher = watchScoreboardSponsor({ stream: "live-1" }, onChange);
    await advance(6000);
    if (property === "opacity") row.opacity = "0";
    else row.hidden = true;
    await advance(250);
    row.opacity = "1";
    row.hidden = false;
    await advance(9000);
    expect(send).not.toHaveBeenCalled();
    await advance(1250);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("starts a fresh exposure when the sponsor changes", async () => {
    watcher = watchScoreboardSponsor({ stream: "live-1" }, onChange);
    await advance(5000);
    const replacement = { ...selected, id: "other", name: "Other", logoUrl: "/api/sponsor-logos/other" };
    fetchSurfaces.mockResolvedValue({ surfaces: { scoreboard: [replacement] } });
    row.hidden = true;
    await advance(25000);
    img.src = "https://courtside.test/api/sponsor-logos/other";
    row.hidden = false;
    await advance(10250);
    expect(send).toHaveBeenCalledTimes(1);
    expect(JSON.parse(send.mock.calls[0][1].body)).toMatchObject({ sponsorId: "other" });
  });

  it.each([
    ["a hidden tab", (on) => { page.hidden = on; page.dispatchEvent(new Event("visibilitychange")); }],
    ["the connection overlay", (on) => { dom.overlay.classList.contains = () => !on; }],
    ["highlight playback", (on) => { state.isPlayingHighlights = on; }],
    ["a sponsor reel", (on) => { dom.wrapper.classList.contains = () => on; }],
    ["video-only fullscreen", (on) => { dom.video.webkitDisplayingFullscreen = on; }],
    ["a removed row", (on) => { row.isConnected = !on; }],
  ])("restarts measurement after %s", async (_name, block) => {
    watcher = watchScoreboardSponsor({ stream: "live-1" }, onChange);
    await advance(9000);
    block(true);
    await advance(250);
    block(false);
    await advance(9000);
    expect(send).not.toHaveBeenCalled();
    await advance(1250);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("waits for the image to load and reports a replay with its own context", async () => {
    state.isVodMode = true;
    img.complete = false;
    watcher = watchScoreboardSponsor({ vod: "archive" }, onChange);
    await advance(11000);
    expect(send).not.toHaveBeenCalled();
    img.complete = true;
    await advance(10250);
    expect(send).toHaveBeenCalledTimes(1);
    expect(JSON.parse(send.mock.calls[0][1].body)).toMatchObject({ vod: "archive", mode: "replay" });
  });

  it("never counts a broken logo and clears an expired profile on refresh", async () => {
    img.naturalWidth = 0;
    watcher = watchScoreboardSponsor({ stream: "live-1" }, onChange);
    await advance(12000);
    expect(onChange).toHaveBeenLastCalledWith(null);
    expect(send).not.toHaveBeenCalled();
    img.naturalWidth = 100;
    await advance(18000);
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ id: "sponsor" }));
    fetchSurfaces.mockRejectedValueOnce(new Error("offline"));
    await advance(30000);
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it("removes the active profile at the next refresh when the surface is switched off", async () => {
    watcher = watchScoreboardSponsor({ stream: "live-1" }, onChange);
    await advance(1000);
    expect(fetchSurfaces).toHaveBeenCalledWith({ stream: "live-1" }, expect.objectContaining({ fresh: true }));
    fetchSurfaces.mockResolvedValue({ surfaces: { corner: [selected] } });
    await advance(29000);
    expect(onChange).toHaveBeenLastCalledWith(null);
    expect(send).toHaveBeenCalledTimes(1);
    await advance(10000);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("ignores an old request when the viewer has left the match", async () => {
    let reply;
    fetchSurfaces.mockReturnValue(new Promise((resolve) => { reply = resolve; }));
    watcher = watchScoreboardSponsor({ stream: "old" }, onChange);
    watcher.dispose();
    reply(response);
    await advance(11_000);
    expect(onChange).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });
});
