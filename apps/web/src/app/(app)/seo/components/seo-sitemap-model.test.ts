import { describe, expect, it } from "vitest";
import { isSitemapLink } from "./seo-sitemap-model";

describe("isSitemapLink", () => {
  it.each([
    ["https://example.com/", "https://example.com/sitemap.xml", true],
    ["https://example.com/", "https://www.example.com/sitemap.xml", true],
    ["https://www.example.com/", "https://example.com/map/pages.XML", true],
    ["https://www.example.com/", "https://www.www.example.com/a.xml", true],
    ["http://example.com/", "https://example.com/sitemap.xml", true],
    ["https://example.com/", "http://example.com/sitemap.xml", false],
    ["https://example.com/", "https://other.example/sitemap.xml", false],
    ["https://example.com/", "https://example.com:8443/sitemap.xml", false],
    ["https://example.com/", "https://example.com/sitemap", false],
    ["https://example.com/", "https://example.com/sitemap.xml?lang=de", false],
    ["https://example.com/", "https://example.com/sitemap.xml#top", false],
    ["https://example.com/", "https://example.com/admin/map.xml", false],
    ["https://example.com/", "https://example.com/account.xml", false],
    ["https://example.com/", "https://example.com/%E0%A4%A.xml", false],
  ])("answers like Core for the site %s and the link %s", (seed, link, ok) => {
    expect(isSitemapLink(link, seed)).toBe(ok);
  });
});
