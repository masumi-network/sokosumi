import { describe, expect, it } from "vitest";
import { legacyReport } from "@/test-fixtures/project-seo";
import {
  parsePublicSeoArtifact,
  publicSeoPayloadSchema,
} from "./project-seo-report";
import {
  assertCrawlNextMatchesRequest,
  crawlContinuationTip,
} from "./seo-crawl-next-report";

const SITE = "https://example.test";
const list = (urls: string[], total = urls.length) => ({
  pages: urls.map((url) => ({ url })),
  total,
});
const none = list([]);

/** A SiteReport crawl section as the SEO bot writes it, with fields Sokosumi does not keep. */
const botCrawl = () => ({
  snapshotId: "a".repeat(64),
  crawl: {
    fetched: 412,
    read: 388,
    statuses: { "2xx": 371, "3xx": 29, "4xx": 9, "5xx": 1, wall: 0, error: 2 },
    sitemapSeeds: 120,
    chunks: 3,
    stop: "page cap",
    skipped: { robots: 0, depth: 0, template: 0, links: 0 },
  },
  links: {
    broken: [
      {
        target: `${SITE}/pricing/old-plan`,
        status: 404,
        linkedFrom: 14,
        sources: [`${SITE}/`, `${SITE}/pricing`],
        anchors: ["Old plan"],
      },
    ],
    brokenTotal: 9,
    chains: [
      {
        start: `${SITE}/old`,
        kind: "chain",
        hops: [
          { url: `${SITE}/old`, status: 301 },
          { url: `${SITE}/new`, status: 301 },
          { url: `${SITE}/pricing`, status: 200 },
        ],
        redirects: 2,
        final: `${SITE}/pricing`,
        linkedFrom: 3,
      },
    ],
    chainsTotal: 5,
    redirectedLinks: 40,
  },
  orphans: {
    state: "not determined",
    reason: "the crawl stopped at the page limit",
  },
  javascript: {
    state: "incomplete",
    shellPages: 3,
    renders: 1,
    rendered: 1,
    groups: [
      {
        group: "/app/*",
        sample: `${SITE}/app/a`,
        state: "needs javascript",
        links: true,
        text: true,
        shellPages: 3,
        rendered: 1,
        failed: 0,
        notRendered: 2,
      },
    ],
    unseen: 2,
    reasons: [],
  },
  pageChecks: {
    pages: 388,
    checked: 380,
    notDetermined: 2,
    missingTitle: list([`${SITE}/docs/setup`], 2),
    missingDescription: list([`${SITE}/docs/setup`]),
    missingH1: list([`${SITE}/docs/faq`], 4),
    duplicatesLeftOut: 0,
    duplicatesNotDetermined: 1,
    duplicatesNotCompared: 1,
    duplicateTitles: {
      compared: 380,
      groups: [
        {
          text: "Pricing | Example",
          size: 4,
          pages: [{ url: `${SITE}/pricing` }, { url: `${SITE}/pricing/a` }],
        },
      ],
      groupsTotal: 3,
    },
    duplicateDescriptions: { compared: 380, groups: [], groupsTotal: 0 },
    sitemap: {
      urls: 120,
      read: 110,
      checked: 108,
      canonicalChecked: 108,
      noindex: {
        pages: [{ url: `${SITE}/draft`, from: ["html"] }],
        total: 1,
      },
      canonicalElsewhere: none,
    },
    canonicals: {
      elsewhere: 3,
      targetNot2xx: {
        pages: [{ url: `${SITE}/a`, canonical: `${SITE}/gone`, status: 404 }],
        total: 1,
      },
      otherHost: {
        pages: [{ url: `${SITE}/b`, canonical: "https://other.test/b" }],
        total: 2,
      },
      conflicting: none,
      changedInRender: none,
      removedInRender: none,
      targetNotRead: list([`${SITE}/c`]),
      unreadable: none,
      unresolved: none,
    },
  },
});

const siteReport = (more: Record<string, unknown>) => ({
  kind: "site",
  rulebookVersion: "v",
  pages: [legacyReport()],
  couldNotSee: [
    { item: "Market research", reason: "no keyword data" },
    {
      item: "Site crawl: Orphan pages",
      reason: "the crawl stopped at the page limit",
    },
  ],
  ...more,
});

/** Parse as the import does, then read the stored row back. */
const stored = (raw: unknown) =>
  publicSeoPayloadSchema.parse(
    JSON.parse(JSON.stringify(parsePublicSeoArtifact(raw))),
  ).siteCrawl;

describe("imported site crawl", () => {
  it("keeps what the crawl found, the totals past each list, and only the crawl's own gaps", () => {
    const crawl = stored(siteReport({ crawl: botCrawl() }));
    expect(crawl?.state).toBe("crawled");
    if (crawl?.state !== "crawled") return;
    expect(crawl).toMatchObject({ fetched: 412, read: 388, stop: "page cap" });
    expect(crawl.links).toMatchObject({
      brokenTotal: 9,
      chainsTotal: 5,
      notJudged: 0,
    });
    expect(crawl.orphans).toEqual({
      state: "not determined",
      reason: "the crawl stopped at the page limit",
    });
    expect(crawl.pageChecks?.missingH1).toEqual({
      urls: [`${SITE}/docs/faq`],
      total: 4,
    });
    expect(crawl.pageChecks?.duplicateTitles).toEqual({
      groups: [
        {
          text: "Pricing | Example",
          size: 4,
          urls: [`${SITE}/pricing`, `${SITE}/pricing/a`],
        },
      ],
      total: 3,
      notDetermined: 1,
    });
    expect(crawl.pageChecks?.noindexInSitemap).toEqual({
      urls: [`${SITE}/draft`],
      total: 1,
      sitemapUrls: 120,
      checked: 108,
    });
    // A canonical the crawl did not read, or a page with no head, is not determined: never a bad one, never a pass.
    expect(crawl.pageChecks?.badCanonicals).toEqual({
      pages: [
        {
          kind: "target not 2xx",
          url: `${SITE}/a`,
          canonical: `${SITE}/gone`,
          status: 404,
        },
        {
          kind: "other host",
          url: `${SITE}/b`,
          canonical: "https://other.test/b",
          status: null,
        },
      ],
      total: 3,
      notDetermined: 3,
    });
    // The bot's not-compared count mixes titles and descriptions: it is words, never a count of titles.
    expect(crawl.gaps).toEqual([
      {
        item: "Duplicate titles",
        reason:
          "the check does not compare the title or the meta description of 1 page: the text holds too many combining marks in a row",
      },
      { item: "Orphan pages", reason: "the crawl stopped at the page limit" },
    ]);
  });

  it("keeps the crawl when one gap is longer than Sokosumi stores", () => {
    // The bot joins the URLs of unread page audits into one reason.
    const urls = Array.from(
      { length: 4 },
      (_, i) => `${SITE}/${"a".repeat(480)}${i}`,
    );
    const crawl = stored(
      siteReport({
        crawl: botCrawl(),
        couldNotSee: [
          {
            item: "Site crawl: 4 URLs of the page audits that the crawl did not fetch again",
            reason: `the page audit's own read gave no response: ${urls.join(", ")}`,
          },
        ],
      }),
    );
    expect(crawl?.state).toBe("crawled");
    if (crawl?.state !== "crawled") return;
    expect(crawl.gaps[1]?.reason).toHaveLength(2000);
    expect(crawl.gaps[1]?.reason.endsWith("…")).toBe(true);
  });

  it("says so when the crawl gave more gaps than Sokosumi stores", () => {
    const crawl = stored(
      siteReport({
        crawl: botCrawl(),
        couldNotSee: Array.from({ length: 60 }, (_, i) => ({
          item: `Site crawl: Gap ${i}`,
          reason: "not read",
        })),
      }),
    );
    if (crawl?.state !== "crawled") throw new Error("expected a crawl");
    expect(crawl.gaps).toHaveLength(50);
    // The duplicate check's own gap comes first: 61 gaps, of which 49 stay.
    expect(crawl.gaps.at(-2)?.item).toBe("Gap 47");
    expect(crawl.gaps.at(-1)).toEqual({
      item: "More gaps",
      reason:
        "the crawl gave 12 more gaps than Sokosumi stores, so no check can be clear",
    });
  });

  it("keeps the readable gaps of a Report with an unreadable one, and clears no check", () => {
    const crawl = stored(
      siteReport({
        crawl: botCrawl(),
        couldNotSee: [
          { item: "Site crawl: Some sitemap URLs", reason: "not read" },
          // A NUL inside the prefix: storage drops it, so the gap is the crawl's.
          { item: "Site cr\u0000awl: Broken links", reason: "not read" },
          { item: 7 },
          { item: " ", reason: "some link targets could not be read" },
          { item: "Site crawl: ", reason: "some redirects could not be read" },
          {
            item: "Site crawl: \u0000",
            reason: "some redirects could not be read",
          },
        ],
      }),
    );
    if (crawl?.state !== "crawled") throw new Error("expected a crawl");
    expect(crawl.gaps.slice(-3)).toEqual([
      { item: "Some sitemap URLs", reason: "not read" },
      { item: "Broken links", reason: "not read" },
      {
        item: "More gaps",
        reason:
          "the Report holds 4 gaps Sokosumi cannot read, so no check can be clear",
      },
    ]);
  });

  it("keeps the crawl and its totals when an example has a URL or a text Sokosumi cannot store", () => {
    const long = `${SITE}/${"x".repeat(4096)}`;
    const raw = botCrawl();
    raw.links.broken[0]!.sources.push(long);
    raw.links.broken.push({ ...raw.links.broken[0]!, target: long });
    raw.links.chains.push({
      ...raw.links.chains[0]!,
      hops: [{ url: long, status: 301 }],
    });
    raw.javascript.groups.push({
      ...raw.javascript.groups[0]!,
      group: "g".repeat(3000),
      reason: "r".repeat(3000),
    } as (typeof raw.javascript.groups)[number]);
    raw.pageChecks.missingTitle.pages.push({ url: long });
    raw.pageChecks.duplicateTitles.groups[0]!.text = "t".repeat(3000);
    raw.pageChecks.duplicateTitles.groups[0]!.pages.push({ url: "\u0000" });
    raw.pageChecks.canonicals.otherHost.pages.push(
      { url: `${SITE}/c`, canonical: long },
      { url: long, canonical: `${SITE}/d` },
    );
    const crawl = stored(
      siteReport({
        crawl: {
          ...raw,
          orphans: { state: "found", urls: [long, `${SITE}/lost`], total: 2 },
        },
      }),
    );
    if (crawl?.state !== "crawled") throw new Error("expected a crawl");
    expect(crawl.links?.broken).toEqual([
      expect.objectContaining({
        target: `${SITE}/pricing/old-plan`,
        sources: [`${SITE}/`, `${SITE}/pricing`],
      }),
    ]);
    expect(crawl.links?.brokenTotal).toBe(9);
    expect(crawl.links?.chains.map((chain) => chain.start)).toEqual([
      `${SITE}/old`,
    ]);
    expect(crawl.pageChecks?.missingTitle).toEqual({
      urls: [`${SITE}/docs/setup`],
      total: 2,
    });
    expect(crawl.pageChecks?.duplicateTitles.groups).toEqual([
      expect.objectContaining({
        text: `${"t".repeat(1999)}…`,
        urls: [`${SITE}/pricing`, `${SITE}/pricing/a`],
      }),
    ]);
    expect(crawl.pageChecks?.badCanonicals.pages.map((row) => row.url)).toEqual(
      [`${SITE}/a`, `${SITE}/b`],
    );
    expect(crawl.orphans).toMatchObject({ urls: [`${SITE}/lost`], total: 2 });
    expect(crawl.javascript?.groups[1]).toMatchObject({
      group: `${"g".repeat(1999)}…`,
      reason: `${"r".repeat(1999)}…`,
    });
    const unknown = stored(
      siteReport({
        crawl: {
          ...botCrawl(),
          orphans: { state: "not determined", reason: "o".repeat(3000) },
        },
      }),
    );
    expect(unknown?.state === "crawled" && unknown.orphans).toEqual({
      state: "not determined",
      reason: `${"o".repeat(1999)}…`,
    });
  });

  it("names no page by a URL the bot cut, and keeps it in the total", () => {
    const cutUrl = { url: `${SITE}/docs`, urlCut: true };
    const raw = botCrawl();
    raw.pageChecks.missingH1.pages.push(cutUrl);
    raw.pageChecks.duplicateTitles.groups[0]!.pages.push(cutUrl);
    raw.pageChecks.canonicals.otherHost.pages.push({
      ...cutUrl,
      canonical: "https://other.test/docs",
    });
    const crawl = stored(siteReport({ crawl: raw }));
    if (crawl?.state !== "crawled") throw new Error("expected a crawl");
    expect(crawl.pageChecks?.missingH1).toEqual({
      urls: [`${SITE}/docs/faq`],
      total: 4,
    });
    expect(crawl.pageChecks?.duplicateTitles.groups[0]?.urls).toEqual([
      `${SITE}/pricing`,
      `${SITE}/pricing/a`,
    ]);
    expect(crawl.pageChecks?.badCanonicals.pages.map((row) => row.url)).toEqual(
      [`${SITE}/a`, `${SITE}/b`],
    );
    expect(crawl.pageChecks?.badCanonicals.total).toBe(3);
  });

  it("says how many pages with a script the crawl read as raw HTML, so no check of what a script sets is clear", () => {
    const raw = botCrawl();
    raw.pageChecks.checked =
      raw.pageChecks.pages - raw.pageChecks.notDetermined;
    const read = (crawl: unknown) => {
      const result = stored(siteReport({ crawl }));
      if (result?.state !== "crawled") throw new Error("expected a crawl");
      return result.gaps.filter(
        (gap) => gap.item === "Pages with a script read as raw HTML",
      );
    };
    expect(read(raw)).toEqual([]);
    // The page checks and the link checks each count them.
    for (const crawl of [
      { ...raw, pageChecks: { ...raw.pageChecks, scriptPagesRawOnly: 7 } },
      { ...raw, javascript: { ...raw.javascript, scriptPagesRawOnly: 7 } },
    ])
      expect(read(crawl)).toEqual([
        {
          item: "Pages with a script read as raw HTML",
          reason: expect.stringContaining("7 pages"),
        },
      ]);
  });

  it("keeps the sitemap URLs that only nofollow links reach", () => {
    const orphans = {
      state: "found",
      sitemapUrls: 120,
      urls: [],
      total: 0,
      nofollowOnly: [`${SITE}/hidden`],
      // A total below its examples counts the examples.
      nofollowOnlyTotal: 0,
    };
    const crawl = stored(siteReport({ crawl: { ...botCrawl(), orphans } }));
    expect(crawl?.state === "crawled" && crawl.orphans).toMatchObject({
      total: 0,
      nofollowOnly: { urls: [`${SITE}/hidden`], total: 1 },
    });
    const none = stored(
      siteReport({
        crawl: {
          ...botCrawl(),
          orphans: { ...orphans, nofollowOnly: [], nofollowOnlyTotal: 0 },
        },
      }),
    );
    expect(none?.state === "crawled" && none.orphans).not.toHaveProperty(
      "nofollowOnly",
    );
  });

  it("counts at least the examples a check lists, so a total too low clears no check", () => {
    const raw = botCrawl();
    raw.links.brokenTotal = 0;
    raw.links.chainsTotal = 0;
    raw.pageChecks.missingTitle.total = 0;
    raw.pageChecks.duplicateTitles.groupsTotal = 0;
    const crawl = stored(
      siteReport({
        crawl: {
          ...raw,
          orphans: { state: "found", urls: [`${SITE}/lost`], total: 0 },
        },
      }),
    );
    if (crawl?.state !== "crawled") throw new Error("expected a crawl");
    expect(crawl.links).toMatchObject({ brokenTotal: 1, chainsTotal: 1 });
    expect(crawl.pageChecks?.missingTitle.total).toBe(
      raw.pageChecks.missingTitle.pages.length,
    );
    expect(crawl.pageChecks?.duplicateTitles.total).toBe(
      raw.pageChecks.duplicateTitles.groups.length,
    );
    expect(crawl.orphans).toMatchObject({ total: 1 });
  });

  it("counts no more pages checked than there are, so a count too high clears no check", () => {
    const raw = botCrawl();
    raw.pageChecks.checked = raw.pageChecks.pages + 3;
    raw.pageChecks.sitemap.checked = raw.pageChecks.sitemap.urls + 3;
    const crawl = stored(siteReport({ crawl: raw }));
    if (crawl?.state !== "crawled") throw new Error("expected a crawl");
    // A page whose head the bot could not read is in no check either.
    expect(crawl.pageChecks).toMatchObject({
      checked: raw.pageChecks.pages - raw.pageChecks.notDetermined,
      noindexInSitemap: { checked: raw.pageChecks.sitemap.urls },
    });
    // More pages without a head than pages read still keeps the crawl.
    raw.pageChecks.notDetermined = raw.pageChecks.pages + 1;
    const noHead = stored(siteReport({ crawl: raw }));
    expect(noHead?.state === "crawled" && noHead.pageChecks?.checked).toBe(0);
  });

  it("keeps no crawl with a negative count, which would cancel a check's undecided pages", () => {
    const raw = botCrawl();
    expect(raw.pageChecks.canonicals.targetNotRead.total).toBeGreaterThan(0);
    const canonicals = { ...raw.pageChecks.canonicals, notClassified: -1 };
    expect(
      stored(
        siteReport({
          crawl: { ...raw, pageChecks: { ...raw.pageChecks, canonicals } },
        }),
      ),
    ).toBeUndefined();
  });

  it("keeps only text PostgreSQL can store", () => {
    // A cut inside a surrogate pair, and a NUL: jsonb refuses both, and the whole import with them.
    const crawl = stored(
      siteReport({
        crawl: botCrawl(),
        couldNotSee: [
          { item: "Site crawl: Long", reason: `${"a".repeat(1998)}😀!` },
          { item: "Site crawl: Nul", reason: "a\u0000b" },
        ],
      }),
    );
    if (crawl?.state !== "crawled") throw new Error("expected a crawl");
    for (const gap of crawl.gaps) {
      expect(gap.reason.isWellFormed()).toBe(true);
      expect(gap.reason).not.toContain("\u0000");
    }
  });

  it("keeps why a site audit has no crawl", () => {
    expect(
      stored(
        siteReport({
          couldNotSee: [
            {
              item: "Site crawl",
              reason: "robots.txt keeps the crawl out",
            },
          ],
        }),
      ),
    ).toEqual({
      state: "not crawled",
      reason: "robots.txt keeps the crawl out",
    });
  });

  it("has no crawl when the owner asked for none, or the report is from before the crawl", () => {
    const notAsked = siteReport({
      request: { crawl: false },
      couldNotSee: [
        { item: "Site crawl", reason: "the Request asked for no site crawl" },
      ],
    });
    expect(stored(notAsked)).toBeUndefined();
    expect(stored(siteReport({}))).toBeUndefined();
  });

  it("still imports the report when its crawl section does not match", () => {
    const raw = siteReport({ crawl: { ...botCrawl(), crawl: { read: -1 } } });
    expect(parsePublicSeoArtifact(raw).pageUrls).toHaveLength(1);
    expect(stored(raw)).toBeUndefined();
  });

  it("keeps a stored row readable when its crawl no longer matches", () => {
    const row = JSON.parse(
      JSON.stringify(parsePublicSeoArtifact(siteReport({ crawl: botCrawl() }))),
    );
    row.siteCrawl.stop = "a stop Sokosumi does not know";
    expect(publicSeoPayloadSchema.parse(row).siteCrawl).toBeUndefined();
  });
});

const PARENT = "b".repeat(64);
const CHILD = "c".repeat(64);

/** A crawl_next Report as the SEO bot writes it: the crawl of the next pages, then full audits of problem pages. */
const crawlNextReport = (more: Record<string, unknown> = {}) => {
  const page = legacyReport();
  page.findings.push({ ...page.findings[0]!, devices: ["mobile"] });
  return {
    kind: "crawl_next",
    request: { url: SITE, mode: "crawl_next", continues: PARENT },
    snapshotId: "d".repeat(64),
    crawl: {
      ...botCrawl(),
      kind: "crawl",
      request: { url: SITE, mode: "crawl", crawlLimits: {} },
      snapshotId: CHILD,
      couldNotSee: [
        { item: "Orphan pages", reason: "earlier crawls' links decide" },
      ],
    },
    head: {
      parent: PARENT,
      crawl: CHILD,
      candidates: 3,
      pick: "agent",
      pages: [
        {
          url: page.request.url,
          pickedFor: ["missing title"],
          snapshotId: page.snapshotId,
        },
        {
          url: `${SITE}/broken`,
          pickedFor: ["broken link"],
          snapshotId: "f".repeat(64),
        },
      ],
      skipped: [{ url: `${SITE}/slow`, reason: "the page Run timed out" }],
    },
    pages: [
      {
        url: page.request.url,
        pickedFor: ["missing title"],
        snapshotId: page.snapshotId,
        report: page,
      },
      {
        url: `${SITE}/broken`,
        pickedFor: ["broken link"],
        snapshotId: "f".repeat(64),
        report: { kind: "not a page report" },
      },
    ],
    ...more,
  };
};

describe("imported crawl continuation", () => {
  it("stores the next pages' crawl, the parent it goes on from, and the audits of its problem pages", () => {
    const payload = publicSeoPayloadSchema.parse(
      JSON.parse(JSON.stringify(parsePublicSeoArtifact(crawlNextReport()))),
    );
    expect(payload).toMatchObject({
      kind: "crawl_next",
      pageUrls: [SITE],
      observedAt: "2026-11-01T12:00:00.000Z",
      // The page audits' Market is no Market the owner chose for the next check.
      countryCode: "",
      languageCode: "",
      findings: [],
      actions: [],
    });
    const crawl = payload.siteCrawl;
    if (crawl?.state !== "crawled") throw new Error("expected a crawl");
    expect(crawl).toMatchObject({
      snapshotId: CHILD,
      startUrl: SITE,
      continues: PARENT,
      fetched: 412,
    });
    // A crawl Report's own gaps carry no "Site crawl: " prefix.
    expect(crawl.gaps).toContainEqual({
      item: "Orphan pages",
      reason: "earlier crawls' links decide",
    });
    // A link to an earlier crawl's page has no status here: the link checks stay undecided.
    expect(crawl.gaps).toContainEqual({
      item: "Broken internal links",
      reason: expect.stringContaining("earlier crawl read was not judged"),
    });
    expect(crawl.deepAudit).toEqual({
      pages: [
        {
          url: legacyReport().request.url,
          pickedFor: ["missing title"],
          // One rule found on two devices is one finding.
          findings: [{ title: "Missing title", severity: "major" }],
          findingsTotal: 1,
        },
      ],
      skipped: [
        { url: `${SITE}/slow`, reason: "the page Run timed out" },
        {
          url: `${SITE}/broken`,
          reason: "Sokosumi could not read the page's audit report",
        },
      ],
    });
  });

  it("refuses a continuation whose parts name different crawls", () => {
    const report = crawlNextReport();
    const other = "9".repeat(64);
    for (const head of [
      { ...report.head, parent: other },
      { ...report.head, crawl: other },
    ])
      expect(() => parsePublicSeoArtifact(crawlNextReport({ head }))).toThrow(
        "names two different crawls",
      );
  });

  it("refuses a continuation whose request names another start page than its crawl", () => {
    for (const url of ["https://other.example/", "not a url"])
      expect(() =>
        parsePublicSeoArtifact(
          crawlNextReport({
            request: { url, mode: "crawl_next", continues: PARENT },
          }),
        ),
      ).toThrow("names two different crawls");
  });

  it("skips a page audit that is not the one this run made, and keeps the crawl", () => {
    const report = crawlNextReport();
    const audit = report.pages[0]!;
    const other = "9".repeat(64);
    for (const page of [
      // An older audit of the same page, from another run.
      { ...audit, report: { ...audit.report, snapshotId: other } },
      // An envelope that names another Snapshot than the run's head.
      {
        ...audit,
        snapshotId: other,
        report: { ...audit.report, snapshotId: other },
      },
    ]) {
      const crawl = parsePublicSeoArtifact({
        ...report,
        pages: [page],
      }).siteCrawl;
      if (crawl?.state !== "crawled") throw new Error("expected a crawl");
      expect(crawl.deepAudit?.pages).toEqual([]);
      expect(crawl.deepAudit?.skipped).toContainEqual({
        url: audit.url,
        reason: "The page's audit report is not the one this run made",
      });
    }
  });

  it("refuses a continuation whose crawl it cannot read, as it holds nothing else", () => {
    expect(() =>
      parsePublicSeoArtifact(
        crawlNextReport({ crawl: { kind: "crawl", couldNotSee: [] } }),
      ),
    ).toThrow("no readable crawl");
    expect(() =>
      parsePublicSeoArtifact(
        crawlNextReport({ request: { url: SITE, continues: "short" } }),
      ),
    ).toThrow("supported format");
  });

  it("refuses a continuation that would never join the chain: no own Snapshot, or its parent's", () => {
    for (const snapshotId of [undefined, "not hex", PARENT])
      expect(() =>
        parsePublicSeoArtifact(
          crawlNextReport({
            crawl: { ...crawlNextReport().crawl, snapshotId },
          }),
        ),
      ).toThrow("no readable crawl");
  });

  it("skips a page whose audit is of another page, or whose report is no object", () => {
    const report = crawlNextReport();
    const audit = report.pages[0]!;
    report.pages = [
      { ...audit, url: `${SITE}/other` },
      { ...audit, url: `${SITE}/text`, report: "the page Run failed" as never },
      { ...audit, url: `${SITE}/list`, report: [] as never },
    ];
    const crawl = parsePublicSeoArtifact(report).siteCrawl;
    if (crawl?.state !== "crawled") throw new Error("expected a crawl");
    expect(crawl.deepAudit?.pages).toEqual([]);
    expect(crawl.deepAudit?.skipped.map((row) => row.url)).toEqual([
      `${SITE}/slow`,
      `${SITE}/other`,
      `${SITE}/text`,
      `${SITE}/list`,
    ]);
    // Private evidence in a page's report still refuses the whole Report.
    report.pages = [
      { ...audit, report: { ...audit.report, searchConsole: {} } as never },
    ];
    expect(() => parsePublicSeoArtifact(report)).toThrow(
      "Only public SEO evidence",
    );
  });

  it("says a page with no finding is not audited when not every check of it passed", () => {
    const report = crawlNextReport();
    const audit = report.pages[0]!;
    const page = audit.report as ReturnType<typeof legacyReport>;
    const withChecklist = (...results: string[]) => {
      report.pages = [
        {
          ...audit,
          report: {
            ...page,
            findings: [],
            checklist: results.map((result, i) => ({
              row: `row-${i}`,
              device: "desktop",
              result,
            })),
          },
        },
      ];
      const crawl = parsePublicSeoArtifact(report).siteCrawl;
      if (crawl?.state !== "crawled") throw new Error("expected a crawl");
      return crawl.deepAudit!;
    };
    // A blocked or not checked check next to a pass, a check that fired with no finding, or no check at all.
    for (const results of [
      ["pass", "blocked"],
      ["pass", "not checked"],
      ["fired"],
      [],
    ]) {
      const deepAudit = withChecklist(...results);
      expect(deepAudit.pages).toEqual([]);
      expect(deepAudit.skipped).toContainEqual({
        url: audit.url,
        reason: expect.stringContaining("not every check of the page passed"),
      });
    }
    // Every check read the page: no finding is "No issues".
    expect(withChecklist("pass").pages).toEqual([
      expect.objectContaining({ url: audit.url, findingsTotal: 0 }),
    ]);
  });

  it("keeps the crawl when a deep-audit entry has a URL Sokosumi cannot store", () => {
    const report = crawlNextReport();
    report.head.skipped.push(
      { url: "", reason: "audit failed" },
      // Storage drops the NUL, which leaves no URL.
      { url: "\u0000", reason: "audit failed" },
    );
    report.pages.push(
      { ...report.pages[1]!, url: "" },
      // The audit still matches its page, as the page key drops the fragment.
      {
        ...report.pages[0]!,
        url: `${report.pages[0]!.url}#${"x".repeat(4096)}`,
      },
    );
    const payload = publicSeoPayloadSchema.parse(
      JSON.parse(JSON.stringify(parsePublicSeoArtifact(report))),
    );
    const crawl = payload.siteCrawl;
    if (crawl?.state !== "crawled") throw new Error("expected a crawl");
    expect(crawl.deepAudit?.pages.map((row) => row.url)).toEqual([
      legacyReport().request.url,
    ]);
    expect(crawl.deepAudit?.skipped.map((row) => row.url)).toEqual([
      `${SITE}/slow`,
      `${SITE}/broken`,
    ]);
  });

  it("keeps the site audit crawl's Snapshot and start URL, so a continuation can go on from it", () => {
    const crawl = stored(
      siteReport({ request: { url: SITE }, crawl: botCrawl() }),
    );
    expect(crawl).toMatchObject({ snapshotId: "a".repeat(64), startUrl: SITE });
    // An id Sokosumi cannot read stops only the continuation.
    const bad = stored(
      siteReport({ crawl: { ...botCrawl(), snapshotId: "not hex" } }),
    );
    expect(bad?.state).toBe("crawled");
    expect(bad && "snapshotId" in bad).toBe(false);
  });

  it("imports a continuation only for its own request", () => {
    const payload = parsePublicSeoArtifact(crawlNextReport());
    const request = { url: `${SITE}/`, continues: PARENT };
    expect(() =>
      assertCrawlNextMatchesRequest(payload, { kind: "crawl_next", request }),
    ).not.toThrow();
    for (const expected of [
      null,
      { kind: "audit_full", request },
      { kind: "crawl_next", request: { ...request, continues: CHILD } },
      {
        kind: "crawl_next",
        request: { ...request, url: "https://other.test" },
      },
    ])
      expect(() => assertCrawlNextMatchesRequest(payload, expected)).toThrow(
        "does not match its requested crawl",
      );
    // An audit Report sent for a continuation's request.
    expect(() =>
      assertCrawlNextMatchesRequest(
        parsePublicSeoArtifact(siteReport({ crawl: botCrawl() })),
        { kind: "crawl_next", request },
      ),
    ).toThrow("does not match its requested crawl");
  });
});

describe("crawl continuation tip", () => {
  const crawl = (snapshotId: string, more: Record<string, unknown> = {}) => {
    const row = stored(
      siteReport({
        request: { url: SITE },
        crawl: { ...botCrawl(), snapshotId },
      }),
    );
    return { ...row, ...more } as NonNullable<typeof row>;
  };
  const audit = (siteCrawl = crawl(PARENT), pageUrls = [`${SITE}/`]) => ({
    kind: "audit_full",
    siteCrawl,
    pageUrls,
  });
  const next = (snapshotId: string, continues: string, stop = "page cap") => ({
    kind: "crawl_next",
    siteCrawl: crawl(snapshotId, { continues, stop }),
    pageUrls: [SITE],
  });

  it("goes on from the newest full audit's crawl, or from the end of its chain", () => {
    expect(crawlContinuationTip([audit()])).toEqual({
      snapshotId: PARENT,
      startUrl: SITE,
    });
    expect(crawlContinuationTip([next(CHILD, PARENT), audit()])).toEqual({
      snapshotId: CHILD,
      startUrl: SITE,
    });
    // A late Report of a second continuation of the same crawl: the oldest stays the chain's, as in Web.
    expect(
      crawlContinuationTip([
        next("7".repeat(64), PARENT),
        next(CHILD, PARENT),
        audit(),
      ]),
    ).toEqual({ snapshotId: CHILD, startUrl: SITE });
  });

  it("has no tip when the chain's last crawl stopped for good", () => {
    expect(
      crawlContinuationTip([next(CHILD, PARENT, "complete"), audit()]),
    ).toBeNull();
    expect(
      crawlContinuationTip([next(CHILD, PARENT, "time"), audit()]),
    ).toEqual({ snapshotId: CHILD, startUrl: SITE });
  });

  it("has no tip when the newest full audit has no crawl, even if an older one has", () => {
    expect(
      crawlContinuationTip([
        { kind: "audit_full", siteCrawl: undefined, pageUrls: [SITE] },
        audit(),
      ]),
    ).toBeNull();
  });

  it("ignores a continuation of another audit's crawl", () => {
    const other = "9".repeat(64);
    expect(crawlContinuationTip([next(CHILD, other), audit()])).toEqual({
      snapshotId: PARENT,
      startUrl: SITE,
    });
  });

  it("has no tip when the audit's crawl starts at a page the audit was not approved for", () => {
    expect(
      crawlContinuationTip([audit(crawl(PARENT), ["https://other.test/"])]),
    ).toBeNull();
  });

  it("has no tip, and does not throw, when a stored crawl names a start that is no URL", () => {
    expect(
      crawlContinuationTip([audit(crawl(PARENT, { startUrl: "/home" }))]),
    ).toBeNull();
  });

  it("has no tip when a continuation reports an earlier crawl's Snapshot as its own", () => {
    expect(
      crawlContinuationTip([next(PARENT, CHILD), next(CHILD, PARENT), audit()]),
    ).toBeNull();
  });
});

describe("the SEO worker's severity of each crawl check", () => {
  const checkSeverity = {
    brokenLinks: "major",
    noindexInSitemap: "major",
    badCanonicals: "major",
    missingTitle: "major",
    redirectChains: "minor",
    missingH1: "major",
    duplicateTitles: "minor",
    orphans: "minor",
    javascript: "minor",
  };
  const severity = (value: unknown) => {
    const crawl = stored(
      siteReport({ crawl: { ...botCrawl(), checkSeverity: value } }),
    );
    if (crawl?.state !== "crawled") throw new Error("expected a crawl");
    return crawl.checkSeverity;
  };

  it("keeps the worker's severities and reads a map it cannot read as absent", () => {
    expect(severity(checkSeverity)).toEqual(checkSeverity);
    expect(
      severity({ ...checkSeverity, missingH1: "critical" }),
    ).toBeUndefined();
    expect(severity(undefined)).toBeUndefined();
  });
});
