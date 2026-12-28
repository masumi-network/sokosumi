import { describe, expect, it, vi } from "vitest";

const netMocks = vi.hoisted(() => ({
  ssrfSafeFetch: vi.fn(),
}));
vi.mock("@sokosumi/net", () => ({
  ssrfSafeFetch: netMocks.ssrfSafeFetch,
}));

import {
  MAX_SITEMAPS,
  parseRobots,
  pickSitePages,
  readSitemapPages,
  sitemapLocations,
} from "./site-pages";

describe("parseRobots", () => {
  it("allows everything when the file is empty", () => {
    expect(parseRobots("").allows("/pricing")).toBe(true);
  });

  it("follows the rules for every robot, the longest match deciding", () => {
    const robots = parseRobots(
      [
        "User-agent: *",
        "Disallow: /app/",
        "Disallow: /*.pdf$",
        "Allow: /app/public/",
        "# a comment",
        "Sitemap: https://acme.io/sitemap-pages.xml",
      ].join("\n"),
    );
    expect(robots.allows("/pricing")).toBe(true);
    expect(robots.allows("/app/settings")).toBe(false);
    expect(robots.allows("/app/public/tour")).toBe(true);
    expect(robots.allows("/files/deck.pdf")).toBe(false);
    expect(robots.allows("/files/deck.pdf.html")).toBe(true);
    expect(robots.sitemaps).toEqual(["https://acme.io/sitemap-pages.xml"]);
  });

  it("uses the group that names us instead of the one for everyone", () => {
    const robots = parseRobots(
      [
        "User-agent: *",
        "Disallow: /",
        "",
        "User-agent: Googlebot",
        "User-agent: SokosumiBot",
        "Disallow: /private",
      ].join("\n"),
    );
    expect(robots.allows("/")).toBe(true);
    expect(robots.allows("/private/x")).toBe(false);
  });

  it("stays out of a site that asks every robot to", () => {
    expect(parseRobots("User-agent: *\nDisallow: /").allows("/")).toBe(false);
  });
});

describe("sitemapLocations", () => {
  it("reads plain and CDATA addresses", () => {
    expect(
      sitemapLocations(
        "<urlset><url><loc>https://acme.io/pricing</loc></url>" +
          "<url><loc><![CDATA[https://acme.io/a?b=1&amp;c=2]]></loc></url></urlset>",
      ),
    ).toEqual(["https://acme.io/pricing", "https://acme.io/a?b=1&c=2"]);
  });
});

describe("pickSitePages", () => {
  it("puts services and client proof ahead of editorial pages and drops product-specific policies", () => {
    expect(
      pickSitePages("https://nmkr.io", [
        "/contact",
        "/blog/post",
        "/blog/features",
        "/agents-privacy",
        "/agents-terms",
        "/agents-acceptable-use",
        "/studio-terms-of-service",
        "/clients",
        "/services",
        "/privacy-engineering",
      ]),
    ).toEqual([
      "https://nmkr.io/",
      "https://nmkr.io/services",
      "https://nmkr.io/clients",
      "https://nmkr.io/blog/post",
      "https://nmkr.io/blog/features",
      "https://nmkr.io/contact",
      "https://nmkr.io/privacy-engineering",
    ]);
  });

  it("keeps how-to guides while skipping standalone terms of service", () => {
    expect(
      pickSitePages("https://acme.io", ["/tos", "/TOS", "/how-tos"]),
    ).toEqual(["https://acme.io/", "https://acme.io/how-tos"]);
  });

  it("keeps the site's own pages once, home first, without legal, sign-in, files or translations", () => {
    expect(
      pickSitePages("https://acme.io", [
        "https://www.acme.io/pricing/",
        "https://acme.io/pricing?ref=nav",
        "https://acme.io/#top",
        "https://other.io/pricing",
        "https://acme.io/privacy",
        "https://acme.io/legal/terms",
        "https://acme.io/sign-in",
        "https://acme.io/brochure.pdf",
        "https://acme.io/de/pricing",
        "https://acme.io/blog/tag/news",
        "https://acme.io/blog/launch",
        "https://acme.io/about",
        "mailto:hi@acme.io",
      ]),
    ).toEqual([
      "https://acme.io/",
      "https://acme.io/pricing",
      "https://acme.io/about",
      "https://acme.io/blog/launch",
    ]);
  });

  it("reads high-signal pages first, caps low-signal hubs at four, and stops at the cap", () => {
    const posts = Array.from(
      { length: 20 },
      (_, index) => `https://acme.io/blog/post-${index}`,
    );
    const picked = pickSitePages(
      "https://acme.io",
      [...posts, "https://acme.io/pricing", "https://acme.io/blog"],
      { allows: (path) => path !== "/blog/post-3" },
      8,
    );
    expect(picked.slice(0, 3)).toEqual([
      "https://acme.io/",
      "https://acme.io/pricing",
      "https://acme.io/blog",
    ]);
    expect(picked).toHaveLength(7);
    expect(picked).not.toContain("https://acme.io/blog/post-3");
    expect(picked.filter((url) => url.includes("/blog/"))).toHaveLength(4);
  });

  it("allows up to 12 pages under Tier 1 and Tier 2 hubs while capping Tier 3/4 hubs at 4", () => {
    const products = Array.from(
      { length: 15 },
      (_, index) => `https://acme.io/products/item-${index}`,
    );
    const caseStudies = Array.from(
      { length: 15 },
      (_, index) => `https://acme.io/case-studies/story-${index}`,
    );
    const blogs = Array.from(
      { length: 10 },
      (_, index) => `https://acme.io/blog/post-${index}`,
    );
    const picked = pickSitePages("https://acme.io", [
      ...blogs,
      ...caseStudies,
      ...products,
    ]);
    expect(picked.filter((url) => url.includes("/products/"))).toHaveLength(12);
    expect(picked.filter((url) => url.includes("/case-studies/"))).toHaveLength(
      12,
    );
    expect(picked.filter((url) => url.includes("/blog/"))).toHaveLength(4);
    // Tier 1 products precede Tier 2 case studies which precede Tier 3 blog posts.
    const firstProduct = picked.findIndex((url) => url.includes("/products/"));
    const firstCaseStudy = picked.findIndex((url) =>
      url.includes("/case-studies/"),
    );
    const firstBlog = picked.findIndex((url) => url.includes("/blog/"));
    expect(firstProduct).toBeLessThan(firstCaseStudy);
    expect(firstCaseStudy).toBeLessThan(firstBlog);
  });

  it("includes linked first-party subdomains within a bounded subdomain share", () => {
    const docsPages = Array.from(
      { length: 12 },
      (_, index) => `https://docs.acme.io/guides/guide-${index}`,
    );
    const studioPages = Array.from(
      { length: 10 },
      (_, index) => `https://studio.acme.io/features/feat-${index}`,
    );
    const picked = pickSitePages("https://acme.io", [
      ...docsPages,
      ...studioPages,
      "https://blog.acme.io/launch",
      "https://status.acme.io/incidents",
      "https://docs.evil.io/api",
      "https://acme.io/pricing",
      "https://acme.io/about",
    ]);
    expect(picked).toContain("https://acme.io/pricing");
    expect(picked).toContain("https://acme.io/about");
    expect(picked).toContain("https://studio.acme.io/features/feat-0");
    expect(picked).toContain("https://docs.acme.io/guides/guide-0");
    expect(picked).not.toContain("https://status.acme.io/incidents");
    expect(picked).not.toContain("https://docs.evil.io/api");
    const subdomainCount = picked.filter(
      (url) => new URL(url).hostname !== "acme.io",
    ).length;
    expect(subdomainCount).toBeLessThanOrEqual(15);
  });

  it("keeps /en/ and /de/ subpages when no unprefixed copy exists without capping the whole site at five", () => {
    const blogPosts = Array.from(
      { length: 8 },
      (_, index) => `https://hiltl.ch/en/blog/post-${index}`,
    );
    const picked = pickSitePages("https://hiltl.ch", [
      "https://hiltl.ch/en",
      "https://hiltl.ch/en/menu",
      "https://hiltl.ch/en/restaurants",
      "https://hiltl.ch/en/catering",
      "https://hiltl.ch/en/academy",
      "https://hiltl.ch/en/shop",
      "https://hiltl.ch/en/club",
      "https://hiltl.ch/de/speisekarte",
      "https://hiltl.ch/en/privacy",
      "https://hiltl.ch/fr/menu",
      ...blogPosts,
    ]);
    expect(picked).toEqual([
      "https://hiltl.ch/",
      "https://hiltl.ch/en/academy",
      "https://hiltl.ch/en/blog/post-0",
      "https://hiltl.ch/en/blog/post-1",
      "https://hiltl.ch/en/blog/post-2",
      "https://hiltl.ch/en/blog/post-3",
      "https://hiltl.ch/en/menu",
      "https://hiltl.ch/en/restaurants",
      "https://hiltl.ch/en/catering",
      "https://hiltl.ch/en/shop",
      "https://hiltl.ch/en/club",
      "https://hiltl.ch/de/speisekarte",
    ]);
  });

  it("keeps the websiteUrl's own language prefix and skips sibling translations", () => {
    expect(
      pickSitePages("https://hiltl.ch/en", [
        "https://hiltl.ch/en/menu",
        "https://hiltl.ch/de/menu",
        "https://hiltl.ch/fr/menu",
      ]),
    ).toEqual(["https://hiltl.ch/", "https://hiltl.ch/en/menu"]);

    expect(
      pickSitePages("https://acme.io", [
        "https://acme.io/pricing",
        "https://acme.io/about",
        "https://acme.io/de",
        "https://acme.io/de/pricing",
        "https://acme.io/de/preise",
        "https://acme.io/de/ueber-uns",
        "https://acme.io/en/pricing",
        "https://acme.io/en/about-us",
      ]),
    ).toEqual([
      "https://acme.io/",
      "https://acme.io/pricing",
      "https://acme.io/about",
    ]);
  });
});

describe("readSitemapPages", () => {
  it("does not open the rest of a sitemap index after the crawl stops", async () => {
    const controller = new AbortController();
    const fetched: string[] = [];
    netMocks.ssrfSafeFetch.mockImplementation(async (url: string) => {
      fetched.push(url);
      controller.abort();
      return new Response(
        "<sitemapindex><loc>https://acme.io/pages.xml</loc></sitemapindex>",
      );
    });
    await readSitemapPages(
      "https://acme.io",
      parseRobots(""),
      controller.signal,
    );
    expect(fetched).toEqual(["https://acme.io/sitemap.xml"]);
  });

  it("falls back to /sitemap_index.xml, prioritizes product sitemaps, and opens up to MAX_SITEMAPS (16)", async () => {
    expect(MAX_SITEMAPS).toBe(16);
    const fetchedUrls: string[] = [];
    netMocks.ssrfSafeFetch.mockImplementation(async (url: string) => {
      fetchedUrls.push(url);
      if (url === "https://acme.io/sitemap.xml") {
        return new Response("Not Found", { status: 404 });
      }
      if (url === "https://acme.io/sitemap_index.xml") {
        return new Response(
          `<sitemapindex>
            <sitemap><loc>https://acme.io/post-sitemap.xml</loc></sitemap>
            <sitemap><loc>https://acme.io/tag-sitemap.xml</loc></sitemap>
            <sitemap><loc>https://acme.io/product-sitemap.xml</loc></sitemap>
            <sitemap><loc>https://acme.io/docs-sitemap.xml</loc></sitemap>
          </sitemapindex>`,
          { status: 200 },
        );
      }
      if (url === "https://acme.io/product-sitemap.xml") {
        return new Response(
          "<urlset><url><loc>https://acme.io/products/api</loc></url></urlset>",
          { status: 200 },
        );
      }
      if (url === "https://acme.io/docs-sitemap.xml") {
        return new Response(
          "<urlset><url><loc>https://docs.acme.io/quickstart</loc></url></urlset>",
          { status: 200 },
        );
      }
      return new Response(
        `<urlset><url><loc>https://acme.io/blog/p1</loc></url></urlset>`,
        { status: 200 },
      );
    });

    const pages = await readSitemapPages("https://acme.io", parseRobots(""));
    expect(fetchedUrls.slice(0, 4)).toEqual([
      "https://acme.io/sitemap.xml",
      "https://acme.io/sitemap_index.xml",
      "https://acme.io/product-sitemap.xml",
      "https://acme.io/docs-sitemap.xml",
    ]);
    expect(pages).toContain("https://acme.io/products/api");
    expect(pages).toContain("https://docs.acme.io/quickstart");
  });
});
