import { expect, it } from "vitest";
import {
  pageResearchCoverage,
  siteResearchCoverage,
} from "@/helpers/seo-research-coverage";
import { seoPageSignals } from "./seo-page-signals";
import { sitemapCandidates, sitemapRoot } from "./seo-setup-sitemap";

it("prefers declared locale over URL hints and ignores hidden and menu actions", () => {
  expect(
    seoPageSignals(
      "https://example.com/en/products",
      `<html lang="de-AT"><head><link rel="alternate" hreflang="x-default" href="/"/><link rel="alternate" hreflang="fr" href="/fr"/></head><body><nav><a>Download</a></nav><h1>Software für Unternehmen</h1><a hidden>Subscribe</a><button>Jetzt <span>kaufen</span></button></body></html>`,
    ),
  ).toEqual({
    primaryLocale: "de-AT",
    locales: ["de-AT", "fr"],
    role: "product",
    action: "buy",
    audience: "Unternehmen",
    objective: "sales",
  });
});
it("does not invent a demographic or choose among conflicting calls to action", () => {
  expect(
    seoPageSignals(
      "https://example.com/",
      "<button>Sign up</button><button>Book a demo</button>",
    ),
  ).toEqual({ action: null });
  expect(seoPageSignals("https://example.com/de/docs", "")).toMatchObject({
    action: "read",
    primaryLocale: "de",
    role: "guide",
  });
});
it("offers public same-origin sitemap hints first and rejects HTML fallbacks", () => {
  const urls = sitemapCandidates(
    "https://example.com/page",
    `Sitemap: https://elsewhere.test/index.xml
Sitemap: https://example.com/index.xml?secret=hidden
Sitemap: https://example.com/odd.xml
Sitemap: https://example.com/odd.xml`,
  );
  expect(urls).toEqual([
    "https://example.com/odd.xml",
    "https://example.com/sitemap.xml",
    "https://example.com/sitemap_index.xml",
    "https://example.com/sitemap-index.xml",
    "https://example.com/wp-sitemap.xml",
  ]);
  expect(sitemapRoot("<html><body><urlset></urlset></body></html>")).toBe(
    false,
  );
  expect(
    sitemapRoot("<?xml version='1.0'?><!-- custom --><sitemapindex>"),
  ).toBe(true);
  expect(
    sitemapRoot("<urlset xmlns='http://www.sitemaps.org/schemas/sitemap/0.9'>"),
  ).toBe(true);
});
it("retains only bounded, unambiguous captures on the audited page", () => {
  const url = "https://example.com/";
  const row = {
    device: "mobile",
    settled: false,
    html: { title: "Example", h1: "", description: "", words: 9, links: 1 },
    rendered: null,
  };
  const saved = pageResearchCoverage({ crawlerViews: [row] }, url);
  expect(siteResearchCoverage({}, url, [saved])[0].crawlerViews).toEqual([row]);
  expect(
    pageResearchCoverage({ crawlerViews: [row, row] }, url).crawlerViews,
  ).toBeUndefined();
  expect(
    pageResearchCoverage(
      {
        crawlerViews: [
          { ...row, html: { ...row.html, title: "a".repeat(281) } },
        ],
      },
      url,
    ).crawlerViews,
  ).toBeUndefined();
});
