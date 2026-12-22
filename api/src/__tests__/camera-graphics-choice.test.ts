import { describe, expect, it } from "vitest";
import { firstGraphics, savedGraphics, checkedTheme } from "../graphics.js";

describe("camera graphics choices", () => {
  it("preserves the first choice and version for later recordings", () => {
    const original = { theme: "standard", version: "old", cameraControlled: true as const };
    expect(firstGraphics([{ createdAt: "2026-01-02", graphics: { theme: "standard", version: "new" } },
      { createdAt: "2026-01-01", graphics: original }])).toEqual(original);
    expect(savedGraphics(original)).toEqual(original);
  });
  it("rejects unknown themes and accepts inheritance", () => {
    expect(checkedTheme(null)).toBeNull();
    expect(() => checkedTheme("not-a-theme")).toThrow();
  });
});
