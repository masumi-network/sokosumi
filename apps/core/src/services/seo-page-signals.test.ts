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
    alternatePages: [{ locale: "fr", url: "https://example.com/fr" }],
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

it("uses the current translated page and refines a generic language to its region", () => {
  const html = `<html lang="en"><link rel="alternate" hreflang="de-AT" href="/de"/>
    <nav>the and this is your own page with all of our offers</nav>
    <h1>Dein Geschenk für die Familie</h1><p>Mit Liebe von uns für dich und deine Liebsten.</p></html>`;
  expect(seoPageSignals("https://example.com/de/", html).primaryLocale).toBe(
    "de-AT",
  );
  expect(
    seoPageSignals(
      "https://example.com/",
      '<html lang="pt"><meta property="og:locale" content="pt_BR">',
    ).primaryLocale,
  ).toBe("pt-BR");
});

it("uses distinct visible words only when the page has no language hints", () => {
  expect(
    seoPageSignals(
      "https://example.com/",
      "<p>Una guía para tu familia con los mejores consejos del equipo</p>",
    ).primaryLocale,
  ).toBe("es");
  expect(
    seoPageSignals(
      "https://example.com/",
      "<script>una guía para tu familia con los consejos del equipo</script><div hidden>for the user with our offer</div><p>die die die die</p>",
    ).primaryLocale,
  ).toBeUndefined();
});

it("recognizes a priced product configurator without treating a free tool as a sale", () => {
  const url = "https://example.com/de/";
  const cta = "<a>Erstelle dein Buch</a>";
  const product =
    '<script type="application/ld+json">{"@graph":[{"@type":"Product","offers":{"@type":"Offer","price":"29.90","priceCurrency":"EUR"}}]}</script>';
  expect(seoPageSignals(url, product + cta)).toMatchObject({
    action: "buy",
    role: "product",
    objective: "sales",
  });
  for (const html of [
    cta,
    product.replace("29.90", "0") + cta,
    product + "<a>Create your account</a>",
    product + "<nav>" + cta + "</nav>",
  ]) {
    expect(seoPageSignals(url, html).action).toBeNull();
  }
});
it("keeps country-specific routes and domains ahead of generic social defaults", () => {
  const page = '<html lang="en"><meta property="og:locale" content="en_US">';
  expect(seoPageSignals("https://example.co.uk/", page).primaryLocale).toBe(
    "en",
  );
  expect(seoPageSignals("https://example.com/en-ca/", page).primaryLocale).toBe(
    "en-CA",
  );
});

it("keeps the language when a page names a Norwegian written form", () => {
  expect(
    seoPageSignals(
      "https://example.com/",
      '<html lang="nb-NO"><link rel="alternate" href="/nn" hreflang="nn">',
    ),
  ).toMatchObject({ primaryLocale: "no-NO", locales: ["no-NO"] });
});

it("keeps explicit shipping markets across offers, excluding blocked regions and seller addresses", () => {
  const product = (country: string) =>
    `<script type="application/ld+json">${JSON.stringify({
      "@type": "Product",
      offers: {
        "@type": "Offer",
        price: 22,
        priceCurrency: "EUR",
        seller: { address: { addressCountry: "FR" } },
        shippingDetails: [
          { shippingDestination: { addressCountry: country } },
          { doesNotShip: true, shippingDestination: { addressCountry: "ES" } },
        ],
      },
    })}</script>`;
  expect(
    seoPageSignals(
      "https://example.com",
      product("at") + product("DE") + product("DE"),
    ).shippingCountries,
  ).toEqual(["AT", "DE"]);
});

it("links declared language pages only, dropping credentials, arbitrary parameters and off-site targets", () => {
  const page = seoPageSignals(
    "https://example.com/en/",
    `<html lang="en"><base href="/shop/">
    <link rel="alternate" hreflang="en" href="/en/#header">
    <link rel="alternate" hreflang="de" href="de/#top">
    <link rel="alternate" hreflang="de" href="de-2/">
    <link rel="alternate" hreflang="nl" href="/?lang=nl">
    <link rel="alternate" hreflang="es" href="/es/?token=private">
    <link rel="alternate" hreflang="fr" href="//other.example/fr">
    <link rel="alternate" hreflang="it" href="https://user@example.com/it">
    <link rel="alternate" hreflang="pt" href="javascript:void(0)">`,
  );
  expect(page.alternatePages).toEqual([
    { locale: "de", url: "https://example.com/shop/de/" },
    { locale: "nl", url: "https://example.com/?lang=nl" },
  ]);
  expect(page.locales).toContain("fr");
});
