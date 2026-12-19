import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const origin = "https://courtside.apps.osaas.io";
const newsletter = "https://www.linkedin.com/newsletters/the-art-of-sideline-streaming-7538839337434509312/";
const file = (path: string) => new URL(`../../public${path}`, import.meta.url);
const page = (path: string) => readFileSync(file(`${path}index.html`), "utf8");
const links = (html: string) => Array.from(html.matchAll(/<a\s[^>]*?href="([^"]+)"/g), m => m[1]);

describe.each([
  { lang: "sv", home: "/sv/", story: "/historien/", other: "/en/story/" },
  { lang: "en", home: "/", story: "/en/story/", other: "/historien/" },
])("$lang story", ({ lang, home, story, other }) => {
  it("links to the story in the landing page's language from the main navigation", () => {
    const html = page(home);
    const nav = html.match(/<nav\b[^>]*class="site-nav"[^>]*>([\s\S]*?)<\/nav>/)?.[1];
    expect(links(nav ?? "")).toContain(story);
    expect(links(html)).not.toContain(other);
  });

  it("features the newsletter and local story between the hero and the demo", () => {
    const html = page(home);
    const between = html.match(/<section class="hero"[^>]*>[\s\S]*?<\/section>([\s\S]*?)<section id="funktioner"/)?.[1];
    const journal = between?.match(/<(section|aside)\b[^>]*class="journal"[^>]*>([\s\S]*?)<\/\1>/)?.[2];
    expect(journal).toBeDefined();
    expect(journal).toMatch(/<img\s[^>]*src="\/historien\/TAoSS\.png"/);
    expect(links(journal ?? "")).toEqual(expect.arrayContaining([newsletter, story]));
    expect(links(page(story))).toContain(newsletter);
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
