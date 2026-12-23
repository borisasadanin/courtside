/** A Restreamer run by someone else: up from the start, and never started or removed through OSC. */
import { describe, it, expect, vi, afterEach } from "vitest";
import { OscInstanceManager } from "../osc-manager.js";

const info = { url: "http://127.0.0.1:8080", rtmpHost: "127.0.0.1:1935" };

afterEach(() => vi.unstubAllGlobals());

describe("a fixed Restreamer", () => {
  it("is up at once, stays up without streams and asks nobody", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const ready = vi.fn();
    const manager = new OscInstanceManager({ instanceName: "x", personalAccessToken: "t", gracePeriodMs: 10, fixed: info, onInstanceReady: ready });
    manager.startBackgroundPolling();
    expect(ready).toHaveBeenCalledWith(info);
    expect(manager.isUp()).toBe(true);
    manager.streamStarted();
    manager.streamEnded();
    await vi.advanceTimersByTimeAsync(60_000);
    await manager.forceStop();
    expect(await manager.ensureRunning()).toEqual(info);
    expect(await manager.forceRecreate()).toEqual(info);
    expect(manager.getState()).toBe("running");
    expect(fetchMock).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});
