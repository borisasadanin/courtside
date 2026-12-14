/** A wrong id must never delete everyone's matches, clips or settings (#295). */
import { describe, expect, it, vi } from "vitest";
import { assertOneThing, MinioClient } from "../minio.js";

describe("deleting everything under a prefix", () => {
  it.each([
    "", "/", "//", ".", "config", "config/", "config//", "config/sponsor-pages/", "clips/", "clips//", "clips/.", "guest/", "uploads/", "sponsors/",
    "../", "./", "ab12cd34/../", "clips/ab12cd34", "ab12cd34", "clips/ab12cd34/.", "uploads//",
  ])("is refused for \"%s\"", async (prefix) => {
    expect(() => assertOneThing(prefix)).toThrow(/Refusing/);
    const client = new MinioClient("http://storage.invalid", "a", "b");
    const sent = vi.fn();
    (client as unknown as { s3: unknown }).s3 = { send: sent };
    await expect(client.deletePrefix(prefix)).rejects.toThrow(/Refusing/);
    expect(sent).not.toHaveBeenCalled();
  });

  it("is refused for a recording named as one of the platform's folders", async () => {
    const client = new MinioClient("http://storage.invalid", "a", "b");
    for (const id of ["config", "guest", "clips", "uploads", ""]) await expect(client.deleteVodFiles(id)).rejects.toThrow(/Refusing/);
  });

  it.each([
    "ab12cd34/", "clips/ab12cd34/", "clips/ab12cd34/a1b2c3d4.", "guest/space1/", "guest/space1/a1b2.", "sponsors/s1/", "config/sponsor-pages/s1/",
    "uploads/0f7c8a52-3b1d-4c6e-9a70-5d2e8b4f1c33/",
  ])("is allowed for %s", (prefix) => {
    expect(() => assertOneThing(prefix)).not.toThrow();
  });
});
