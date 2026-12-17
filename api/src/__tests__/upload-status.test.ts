/**
 * #295: what the admin reads about a camera's upload. The rules live in the
 * website (web/modules/upload-status.js).
 */
import { describe, it, expect } from "vitest";
import { uploadStatus, uploadsSummary, byUrgency } from "../../../web/modules/upload-status.js";

const NOW = Date.parse("2026-12-14T20:00:00Z");
const GB = 1024 ** 3;
const rec = {
  state: "waiting", mode: "live", cameraName: "Boris", receivedBytes: GB, totalBytes: 4 * GB,
  updatedAt: "2026-12-14T19:50:00Z", error: null,
};

describe("an upload's status", () => {
  it("names the camera it waits for and how much has come", () => {
    const s = uploadStatus(rec, NOW);
    expect(s).toMatchObject({ tone: "wait", text: "Väntar på uppladdning från kamera Boris", percent: 25, stuck: false });
    expect(s.detail).toBe("25 % uppladdat (1.0 GB av 4.0 GB)");
  });

  it("is stuck when nothing has happened for a day, and only while it waits", () => {
    const old = { ...rec, updatedAt: "2026-12-13T19:00:00Z" };
    expect(uploadStatus(old, NOW).stuck).toBe(true);
    expect(uploadStatus({ ...old, state: "processing" }, NOW).stuck).toBe(false);
    expect(uploadStatus({ ...old, state: "done" }, NOW).stuck).toBe(false);
  });

  it("never says 100 % before everything is there, and nothing when the size is unknown", () => {
    expect(uploadStatus({ ...rec, receivedBytes: 4 * GB - 1 }, NOW).percent).toBe(99);
    expect(uploadStatus({ ...rec, receivedBytes: 0 }, NOW).detail).toBe("0 % uppladdat (0 B av 4.0 GB)");
    expect(uploadStatus({ ...rec, receivedBytes: 0, totalBytes: 0 }, NOW)).toMatchObject({ percent: null, detail: "" });
  });

  it("says what went wrong, and that nothing is lost", () => {
    const s = uploadStatus({ ...rec, state: "failed", error: "Ljudet saknas i två delar" }, NOW);
    expect(s.tone).toBe("error");
    expect(s.detail).toBe("Ljudet saknas i två delar. Den tidigare reprisen ligger kvar, och inspelningen finns kvar på telefonen.");
    // Nothing was sent live: there is no earlier replay
    expect(uploadStatus({ ...rec, state: "failed", mode: "local" }, NOW).detail).toBe("Inspelningen finns kvar på telefonen.");
    // The replay was swapped although a piece is missing: the earlier one is not what plays
    expect(uploadStatus({ ...rec, state: "failed", swapped: true, error: "Reprisen är bytt, men 0:50 av matchen saknas i den" }, NOW).detail)
      .toBe("Reprisen är bytt, men 0:50 av matchen saknas i den. Inspelningen finns kvar på telefonen.");
  });

  it("has words for every state in the contract, and gets by with one it does not know", () => {
    expect(uploadStatus({ ...rec, state: "processing" }, NOW).text).toBe("Bearbetas");
    for (const state of ["done", "not_needed", "deleted"]) {
      expect(uploadStatus({ ...rec, state }, NOW).tone).toBe("done");
    }
    expect(uploadStatus({ ...rec, state: "something-new" }, NOW).text).toBe("Inspelning från kamera Boris");
    expect(uploadStatus({ state: "waiting" }, NOW).text).toBe("Väntar på uppladdning från kameran");
  });
});

describe("all uploads", () => {
  const list = ["done", "waiting", "failed", "processing", "waiting"].map((state) => ({ ...rec, state }));

  it("are summed up for the overview, finished ones left out", () => {
    expect(uploadsSummary(list)).toBe("1 uppladdning gick fel · 2 väntar på uppladdning · 1 bearbetas");
    expect(uploadsSummary([{ ...rec, state: "done" }])).toBe("");
    expect(uploadsSummary([])).toBe("");
  });

  it("show what needs the admin first", () => {
    expect([...list].sort(byUrgency).map((r) => r.state)).toEqual(["failed", "waiting", "waiting", "processing", "done"]);
  });
});
