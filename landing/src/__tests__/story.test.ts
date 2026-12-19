import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const origin = "https://courtside.apps.osaas.io";
const file = (path: string) => new URL(`../../public${path}`, import.meta.url);
const page = (path: string) => readFileSync(file(`${path}index.html`), "utf8");
const links = (html: string) => Array.from(html.matchAll(/<a\s[^>]*?href="([^"]+)"/g), m => m[1]);

describe.each([
  { lang: "sv", home: "/sv/", story: "/historien/", other: "/en/story/" },
  { lang: "en", home: "/", story: "/en/story/", other: "/historien/" },
])("$lang story", ({ lang, home, story, other }) => {
  it("links to the story in the landing page's language", () => {
    const targets = links(page(home));
    expect(targets).toContain(story);
    expect(targets).not.toContain(other);
  });

  it("identifies its language and URL and links to the translation and home", () => {
    const html = page(story);
    expect(html).toContain(`<html lang="${lang}"`);
    expect(html).toContain(`rel="canonical" href="${origin}${story}"`);
    expect(links(html)).toEqual(expect.arrayContaining([other, home]));
  });

  it("resolves images and stylesheets from the story's directory", () => {
    for (const [, src] of page(story).matchAll(/<(?:img\s[^>]*?src|link rel="stylesheet" href)="([^"]+)"/g)) {
      const url = new URL(src, origin + story);
      if (url.origin === origin) expect(existsSync(file(url.pathname)), url.pathname).toBe(true);
    }
  });
});
