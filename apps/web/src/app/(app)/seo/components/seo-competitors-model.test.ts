import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { describe, expect, it } from "vitest";
import {
  buildProductCompetitorComparison,
  competitorKeywordOptions,
  competitorMatchesSearch,
  competitorPageOptions,
  competitorSites,
  DEFAULT_SEO_COMPETITOR_FACETS,
  filterAndSortCompetitorSites,
  matchProductCompetitors,
  nextCompetitorSort,
  seoHost,
  seoSiteOrigin,
} from "./seo-competitors-model";

type Competitor = ProjectSeoWorkspace["competitors"][number];

function row(
  url: string,
  rank: number | null,
  extra: Partial<Competitor> = {},
): Competitor {
  return {
    id: url,
    url,
    role: "competitor",
    confirmed: false,
    source: "search",
    rank,
    backlinks: null,
    referringDomains: null,
    observedAt: null,
    observationId: "check",
    version: 0,
    canConfirm: true,
    exclusionReason: null,
    ...extra,
  };
}

describe("competitorSites", () => {
  it("shows one row per site with its best placed page first", () => {
    const { sites } = competitorSites([
      row("https://unplaced.com/", null),
      row("https://other.com/", 2),
      row("https://www.rival.com/b", 4),
      row("https://second-unplaced.com/", null),
      row("https://rival.com/a", 1),
      row("https://rival.com/c", null),
    ]);
    // The best placed site leads; sites without a place follow in the order of the check.
    expect(sites.map((site) => site.host)).toEqual([
      "rival.com",
      "other.com",
      "unplaced.com",
      "second-unplaced.com",
    ]);
    expect(sites[0].pages.map((page) => page.url)).toEqual([
      "https://rival.com/a",
      "https://www.rival.com/b",
      "https://rival.com/c",
    ]);
    expect(sites[0].best).toBe(1);
  });

  it("leads with the page the reader chose, and keeps the best place of the site", () => {
    const { sites } = competitorSites([
      row("https://rival.com/a", 1),
      row("https://first.com/", 3),
      row("https://rival.com/b", 7, { confirmed: true }),
    ]);
    expect(sites.map((site) => site.host)).toEqual(["rival.com", "first.com"]);
    expect(sites[0].lead.url).toBe("https://rival.com/b");
    expect(sites[0].best).toBe(1);
  });

  it("puts platforms apart, but never a site the reader chose", () => {
    const found = competitorSites([
      row("https://www.youtube.com/watch?v=1", 1),
      row("https://en.wikipedia.org/wiki/Battery", 2),
      row("https://support.apple.com/en-us/1", 3),
      row("https://www.apple.com/mac/", 4),
      row("https://notyoutube.com/", 5),
      // A forum of any vendor is a platform; a site whose own name is "forum" is not.
      row("https://forums.macrumors.com/threads/1", 6),
      row("https://forum.com/", 7),
    ]);
    expect(found.platforms.map((site) => site.host)).toEqual([
      "youtube.com",
      "en.wikipedia.org",
      "support.apple.com",
      "forums.macrumors.com",
    ]);
    expect(found.sites.map((site) => site.host)).toEqual([
      "apple.com",
      "notyoutube.com",
      "forum.com",
    ]);
    // A page the reader added and then stopped tracking is still their choice.
    const chosen = competitorSites([
      row("https://www.youtube.com/@rival", 1, { confirmed: true }),
      row("https://www.reddit.com/r/rival", null, { source: "saved" }),
    ]);
    expect(chosen.platforms).toEqual([]);
    expect(chosen.sites).toHaveLength(2);
  });

  it("breaks equal best-rank ties by page count then referring domains", () => {
    const { sites } = competitorSites([
      row("https://thin-blog.com/a", 1, { referringDomains: 0 }),
      row("https://linked-blog.com/a", 1, { referringDomains: 12 }),
      row("https://multi-page.com/a", 1, { referringDomains: 0 }),
      row("https://multi-page.com/b", 4, { referringDomains: 0 }),
    ]);
    expect(sites.map((site) => site.host)).toEqual([
      "multi-page.com",
      "linked-blog.com",
      "thin-blog.com",
    ]);
  });

  it("moves software download portals and directories into platforms unless confirmed", () => {
    const found = competitorSites([
      row("https://download.cnet.com/battery/1.html", 1),
      row("https://macdownload.informer.com/battery/", 1),
      row("https://apponic.com/s/battery-monitor/", 2),
      row("https://aldente.app/", 3),
    ]);
    expect(found.platforms.map((site) => site.host)).toEqual([
      "download.cnet.com",
      "macdownload.informer.com",
      "apponic.com",
    ]);
    expect(found.sites.map((site) => site.host)).toEqual(["aldente.app"]);
  });

  it("has no best place where no page has a rank", () => {
    expect(
      competitorSites([row("https://rival.com/", null)]).sites[0].best,
    ).toBeNull();
  });
});

describe("seoHost and seoSiteOrigin", () => {
  it("keeps a value that is no URL and resolves clean origins", () => {
    expect(seoHost("not a url")).toBe("not a url");
    expect(seoHost("https://www.Example.com/x")).toBe("example.com");
    expect(seoSiteOrigin("https://download.cnet.com/battery/1.html")).toBe(
      "https://download.cnet.com",
    );
    expect(seoSiteOrigin("not a url")).toBe("not a url");
  });
});

describe("matchProductCompetitors", () => {
  it("matches audit-detected and project-tracked product competitors to SEO search rows by host and computes best rank", () => {
    const matched = matchProductCompetitors(
      [
        {
          id: "pc-1",
          name: "AlDente",
          host: "apphousekitchen.com",
          websiteUrl: "https://www.apphousekitchen.com/",
          pricingUrl: "https://apphousekitchen.com/pricing",
          source: "both",
          priceModel: "freemium",
          priceQuote: "Free & Pro",
          estimatedMonthlyVisits: 10710,
          keywordCount: 68,
          trackedCompetitorId: "pc-1",
          auditStatus: "product",
        },
        {
          id: "audit:coconut-flavour.com",
          name: "CoconutBattery",
          host: "coconut-flavour.com",
          websiteUrl: "https://coconut-flavour.com/coconutbattery/",
          pricingUrl: null,
          source: "audit",
          priceModel: "freemium",
          priceQuote: null,
          estimatedMonthlyVisits: 4072,
          keywordCount: 179,
          trackedCompetitorId: null,
          auditStatus: "product",
        },
        {
          id: "pc-3",
          name: "Stealth Rival",
          host: null,
          websiteUrl: null,
          pricingUrl: null,
          source: "project",
          priceModel: null,
          priceQuote: null,
          estimatedMonthlyVisits: null,
          keywordCount: null,
          trackedCompetitorId: "pc-3",
          auditStatus: "unchecked",
        },
      ],
      [
        row("https://apphousekitchen.com/aldente/", 4, { confirmed: true }),
        row("https://apphousekitchen.com/blog/battery", 2),
        row("https://coconut-flavour.com/coconutbattery/", 7),
      ],
    );
    expect(matched[0]).toMatchObject({
      host: "apphousekitchen.com",
      trackedInSeo: true,
      bestRank: 2,
    });
    expect(matched[1]).toMatchObject({
      host: "coconut-flavour.com",
      trackedInSeo: false,
      bestRank: 7,
    });
    expect(matched[2]).toMatchObject({
      host: null,
      trackedInSeo: false,
      existingVersion: null,
      bestRank: null,
    });
  });

  it("treats unconfirmed saved rows as not tracked and exposes existingVersion for optimistic-lock saves", () => {
    const matched = matchProductCompetitors(
      [
        {
          id: "pc-unconfirmed",
          name: "CoconutBattery",
          host: "coconut-flavour.com",
          websiteUrl: "https://coconut-flavour.com/",
          pricingUrl: null,
          source: "audit",
          priceModel: null,
          priceQuote: null,
          estimatedMonthlyVisits: null,
          keywordCount: null,
          trackedCompetitorId: null,
          auditStatus: "product",
        },
      ],
      [
        row("https://coconut-flavour.com/", 6, {
          confirmed: false,
          source: "saved",
          version: 3,
        }),
      ],
    );
    expect(matched[0]).toMatchObject({
      host: "coconut-flavour.com",
      trackedInSeo: false,
      existingVersion: 3,
      bestRank: 6,
    });
  });
});

describe("Search competitor keyword, page, rank, links, and sort filters", () => {
  it("extracts keyword & page facets, filters with keyword-specific rank, and matches keyword text in search", () => {
    const rows = [
      row("https://alpha.example/guide", 1, {
        referringDomains: 0,
        keywords: [
          { keyword: "macbook battery health", position: 1 },
          { keyword: "battery charge limit", position: 9 },
        ],
        scopePageUrls: ["https://site.example/"],
      }),
      row("https://beta.example/app", 4, {
        referringDomains: 12,
        keywords: [{ keyword: "battery charge limit", position: 2 }],
        scopePageUrls: ["https://site.example/features/charge-limit"],
      }),
      row("https://beta.example/blog", 14, {
        referringDomains: 3,
        keywords: [{ keyword: "macbook battery health", position: 14 }],
        scopePageUrls: ["https://site.example/"],
      }),
    ];
    const { sites } = competitorSites(rows);

    expect(competitorKeywordOptions(sites)).toEqual([
      { keyword: "battery charge limit", count: 2 },
      { keyword: "macbook battery health", count: 2 },
    ]);
    expect(competitorPageOptions(sites)).toEqual([
      { pageUrl: "https://site.example/", count: 2 },
      { pageUrl: "https://site.example/features/charge-limit", count: 1 },
    ]);

    // Filtering by keyword shows keyword-specific position and sorts by that position.
    const byKw = filterAndSortCompetitorSites(sites, {
      ...DEFAULT_SEO_COMPETITOR_FACETS,
      keyword: "battery charge limit",
    });
    expect(byKw.map((s) => [s.host, s.displayRank])).toEqual([
      ["beta.example", 2],
      ["alpha.example", 9],
    ]);

    // Rank bucket applies to keyword-specific position when keyword is selected.
    const top3ForKw = filterAndSortCompetitorSites(sites, {
      ...DEFAULT_SEO_COMPETITOR_FACETS,
      keyword: "battery charge limit",
      rankBucket: "top3",
    });
    expect(top3ForKw.map((s) => s.host)).toEqual(["beta.example"]);

    // Page filter + links filter + sort by pages.
    expect(
      filterAndSortCompetitorSites(sites, {
        ...DEFAULT_SEO_COMPETITOR_FACETS,
        pageUrl: "https://site.example/features/charge-limit",
      }).map((s) => s.host),
    ).toEqual(["beta.example"]);
    expect(
      filterAndSortCompetitorSites(sites, {
        ...DEFAULT_SEO_COMPETITOR_FACETS,
        linkFilter: "linked",
      }).map((s) => s.host),
    ).toEqual(["beta.example"]);
    expect(
      filterAndSortCompetitorSites(sites, {
        ...DEFAULT_SEO_COMPETITOR_FACETS,
        sortBy: "pages",
      }).map((s) => s.host),
    ).toEqual(["beta.example", "alpha.example"]);

    // Unified search matches ranked keywords as well as URLs.
    expect(competitorMatchesSearch(rows[1], "charge limit")).toBe(true);
    expect(competitorMatchesSearch(rows[0], "unmatched term")).toBe(false);
  });
});

describe("buildProductCompetitorComparison", () => {
  const product = (
    id: string,
    name: string,
    overrides: Partial<
      NonNullable<ProjectSeoWorkspace["productCompetitors"]>[number]
    > = {},
  ): NonNullable<ProjectSeoWorkspace["productCompetitors"]>[number] => ({
    id,
    name,
    host: `${id}.example`,
    websiteUrl: `https://${id}.example/`,
    pricingUrl: null,
    source: "audit",
    priceModel: "freemium",
    priceQuote: null,
    estimatedMonthlyVisits: null,
    keywordCount: null,
    trackedCompetitorId: null,
    auditStatus: "product",
    ...overrides,
  });

  it("suppresses a single-entity 100% bar when 0 rivals have visits or only 1 entity has visits", () => {
    const siteOnly = buildProductCompetitorComparison({
      pages: [
        { url: "https://www.Example.COM/" },
      ] as ProjectSeoWorkspace["pages"],
      productCompetitors: [
        product("a", "Alpha", { estimatedMonthlyVisits: null }),
        product("blog", "Blog", {
          estimatedMonthlyVisits: 9000,
          auditStatus: "not_product",
        }),
      ],
      strategy: {
        business: {
          site: { model: "one-time", quote: "$14" },
          competitors: [],
          conflict: null,
        },
        markets: {
          rows: [],
          outside: null,
          siteVisits: true,
          hosts: [
            {
              host: "www.Example.COM",
              role: "site",
              etv: 1000,
              fetchedAt: "2026-12-06",
              unavailable: false,
            },
          ],
        },
      } as unknown as ProjectSeoWorkspace["strategy"],
    });
    expect(siteOnly?.siteHost).toBe("example.com");
    expect(siteOnly?.sitePriceModel).toBe("one-time");
    expect(siteOnly?.rows).toEqual([]);

    const oneRivalOnly = buildProductCompetitorComparison({
      pages: [{ url: "https://example.com/" }] as ProjectSeoWorkspace["pages"],
      productCompetitors: [
        product("a", "Alpha", { estimatedMonthlyVisits: 500 }),
      ],
      strategy: null,
    });
    expect(oneRivalOnly).toBeNull();
  });

  it("computes traffic share across site and measured rivals while excluding not_product and normalizing bare hosts", () => {
    const result = buildProductCompetitorComparison({
      pages: [{ url: "https://example.com/" }] as ProjectSeoWorkspace["pages"],
      productCompetitors: [
        product("a", "Alpha", {
          host: "www.Alpha.EXAMPLE",
          estimatedMonthlyVisits: 3000,
        }),
        product("blog", "Blog", {
          estimatedMonthlyVisits: 5000,
          auditStatus: "not_product",
        }),
      ],
      strategy: {
        business: {
          site: { model: "one-time", quote: "$14" },
          competitors: [],
          conflict: null,
        },
        markets: {
          rows: [],
          outside: null,
          siteVisits: true,
          hosts: [
            {
              host: "www.Example.COM",
              role: "site",
              etv: 1000,
              fetchedAt: "2026-12-06",
              unavailable: false,
            },
          ],
        },
      } as unknown as ProjectSeoWorkspace["strategy"],
    });
    expect(result?.totalComparedVisits).toBe(4000);
    expect(result?.rows).toEqual([
      {
        key: "site",
        name: "example.com",
        host: "example.com",
        isSite: true,
        estimatedMonthlyVisits: 1000,
        trafficShare: 0.25,
      },
      {
        key: "a",
        name: "Alpha",
        host: "alpha.example",
        isSite: false,
        estimatedMonthlyVisits: 3000,
        trafficShare: 0.75,
      },
    ]);

    const matched = matchProductCompetitors(
      [product("a", "Alpha", { host: "www.Alpha.EXAMPLE" })],
      [row("https://alpha.example/page", 2, { confirmed: true })],
    );
    expect(matched[0]).toMatchObject({
      host: "alpha.example",
      trackedInSeo: true,
      bestRank: 2,
    });
  });
});

describe("competitor column sort", () => {
  const { sites } = competitorSites([
    row("https://alpha.example/", 3, { backlinks: 5, referringDomains: 2 }),
    row("https://beta.example/a", 1, { backlinks: 50, referringDomains: 9 }),
    row("https://beta.example/b", 6),
    row("https://gamma.example/", null),
  ]);
  const hosts = (sortBy: Parameters<typeof nextCompetitorSort>[1]) =>
    [false, true].map((sortReversed) =>
      filterAndSortCompetitorSites(sites, {
        ...DEFAULT_SEO_COMPETITOR_FACETS,
        sortBy,
        sortReversed,
      }).map((site) => site.host),
    );

  it("sorts every column in both directions and keeps a site with no value last", () => {
    const [alpha, beta, gamma] = [
      "alpha.example",
      "beta.example",
      "gamma.example",
    ];
    expect(hosts("rank")).toEqual([
      [beta, alpha, gamma],
      [alpha, beta, gamma],
    ]);
    expect(hosts("site")).toEqual([
      [alpha, beta, gamma],
      [gamma, beta, alpha],
    ]);
    expect(hosts("pages")).toEqual([
      [beta, alpha, gamma],
      [alpha, gamma, beta],
    ]);
    expect(hosts("backlinks")).toEqual([
      [beta, alpha, gamma],
      [alpha, beta, gamma],
    ]);
    expect(hosts("domains")).toEqual([
      [beta, alpha, gamma],
      [alpha, beta, gamma],
    ]);
  });

  it("flips the sorted column on a second click and starts another column in its own direction", () => {
    const first = nextCompetitorSort(DEFAULT_SEO_COMPETITOR_FACETS, "domains");
    expect(first).toEqual({ sortBy: "domains", sortReversed: false });
    const second = nextCompetitorSort(first, "domains");
    expect(second).toEqual({ sortBy: "domains", sortReversed: true });
    expect(nextCompetitorSort(second, "site")).toEqual({
      sortBy: "site",
      sortReversed: false,
    });
  });
});
