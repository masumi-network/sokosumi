import { describe, expect, it } from "vitest";
import {
  assertGa4LandingHost,
  ga4LandingHostArguments,
  ga4LandingPageArguments,
  ga4LandingPlan,
  ga4OutcomeCountries,
  ga4OutcomeCountryArguments,
  normalizeGa4LandingPages,
} from "./native-ga4-landing";
import type { NativeStatisticsQuery } from "./native-statistics";

const query: NativeStatisticsQuery = {
  provider: "ga4",
  propertyId: "properties/123",
  pageUrls: ["https://example.com/", "https://example.com/shop?ref=nav"],
  from: "2026-01-01",
  to: "2026-01-31",
  channel: "all",
};
function report(rows: Array<[string, string, string]>) {
  return {
    dimensionHeaders: [{ name: "landingPagePlusQueryString" }],
    metricHeaders: [{ name: "sessions" }, { name: "keyEvents" }],
    rows: rows.map(([path, sessions, keyEvents]) => ({
      dimensionValues: [{ value: path }],
      metricValues: [{ value: sessions }, { value: keyEvents }],
    })),
  };
}

describe("GA4 key events per landing page", () => {
  it("proves a single matching property host without filters that could hide another host", () => {
    expect(ga4LandingHostArguments(query)).toEqual({
      property: query.propertyId,
      dateRanges: [{ startDate: query.from, endDate: query.to }],
      dimensions: [{ name: "hostName" }],
      metrics: [{ name: "sessions" }],
      limit: 2,
      returnPropertyQuota: true,
    });
    const inventory = {
      dimensionHeaders: [{ name: "hostName" }],
      metricHeaders: [{ name: "sessions" }],
      rows: [
        {
          dimensionValues: [{ value: "example.com" }],
          metricValues: [{ value: "12" }],
        },
      ],
      rowCount: 1,
    };
    expect(() => assertGa4LandingHost(query, inventory)).not.toThrow();
    for (const patch of [
      { dimensionHeaders: [{ name: "pagePath" }] },
      { metadata: { dataLossFromOtherRow: true } },
      { rows: [] },
      { metricHeaders: [{ name: "views" }] },
    ])
      expect(() =>
        assertGa4LandingHost(query, { ...inventory, ...patch }),
      ).toThrow();
    expect(() =>
      assertGa4LandingHost(
        {
          ...query,
          pageUrls: [...query.pageUrls, "https://blog.example.com/other"],
        },
        inventory,
      ),
    ).toThrow();
  });

  it("asks for the selected paths with their query strings, organic sessions only, whatever the channel", () => {
    const args = ga4LandingPageArguments(query);
    expect(args.dimensionFilter).toEqual({
      andGroup: {
        expressions: [
          {
            filter: {
              fieldName: "landingPagePlusQueryString",
              inListFilter: {
                values: ["/", "/shop?ref=nav"],
                caseSensitive: true,
              },
            },
          },
          {
            filter: {
              fieldName: "sessionDefaultChannelGroup",
              stringFilter: {
                matchType: "EXACT",
                value: "Organic Search",
                caseSensitive: true,
              },
            },
          },
        ],
      },
    });
    expect(args.limit).toBe(2);
  });

  it("maps each landing path back to its page and leaves an unreported page out", () => {
    expect(
      normalizeGa4LandingPages(query, report([["/shop?ref=nav", "12", "0"]])),
    ).toEqual({
      channel: "organic",
      rows: [
        {
          pageUrl: "https://example.com/shop?ref=nav",
          sessions: 12,
          keyEvents: 0,
        },
      ],
    });
  });

  it.each(["organic", "ai_assistant"] as const)(
    "refuses %s landing totals that Google thresholded, sampled or put into other rows",
    (channel) => {
      for (const metadata of [
        { subjectToThresholding: true },
        { dataLossFromOtherRow: true },
        {
          samplingMetadatas: [
            { samplesReadCount: "1", samplingSpaceSize: "100" },
          ],
        },
      ]) {
        const payload = report([["/", "12", "1"]]);
        if (channel === "ai_assistant") {
          payload.dimensionHeaders.push({ name: "sessionSource" });
          payload.rows[0].dimensionValues.push({ value: "chatgpt.com" });
        }
        expect(() =>
          normalizeGa4LandingPages(
            { ...query, channel },
            { ...payload, metadata },
          ),
        ).toThrow("Landing page totals are incomplete");
      }
    },
  );

  it("refuses truncated organic landing totals instead of treating missing pages as unmeasured", () => {
    expect(() =>
      normalizeGa4LandingPages(query, {
        ...report([["/", "12", "1"]]),
        rowCount: 2,
      }),
    ).toThrow("Landing page totals are incomplete");
  });

  it("refuses a landing page outside the selection, a repeated one or another grouping", () => {
    expect(() =>
      normalizeGa4LandingPages(query, report([["/other", "1", "1"]])),
    ).toThrow("outside the selection");
    expect(() =>
      normalizeGa4LandingPages(
        query,
        report([
          ["/", "1", "1"],
          ["/", "2", "0"],
        ]),
      ),
    ).toThrow("outside the selection");
    expect(() =>
      normalizeGa4LandingPages(query, {
        ...report([]),
        metricHeaders: [{ name: "keyEvents" }, { name: "sessions" }],
      }),
    ).toThrow("different landing page grouping");
  });

  it("splits an AI Assistant read by assistant and adds each page up", () => {
    const aiQuery = { ...query, channel: "ai_assistant" as const };
    const args = ga4LandingPageArguments(aiQuery);
    expect(args.dimensions).toEqual([
      { name: "landingPagePlusQueryString" },
      { name: "sessionSource" },
    ]);
    expect(JSON.stringify(args.dimensionFilter)).toContain(
      '"value":"AI Assistant"',
    );
    const sourced = (rows: Array<[string, string, string, string]>) => ({
      dimensionHeaders: [
        { name: "landingPagePlusQueryString" },
        { name: "sessionSource" },
      ],
      metricHeaders: [{ name: "sessions" }, { name: "keyEvents" }],
      rows: rows.map(([path, source, sessions, keyEvents]) => ({
        dimensionValues: [{ value: path }, { value: source }],
        metricValues: [{ value: sessions }, { value: keyEvents }],
      })),
      rowCount: rows.length,
    });
    expect(
      normalizeGa4LandingPages(
        aiQuery,
        sourced([
          ["/", "perplexity.ai", "2", "0"],
          ["/", "chatgpt.com", "5", "1"],
          ["/shop?ref=nav", "chatgpt.com", "1", "1"],
        ]),
      ),
    ).toEqual({
      channel: "ai_assistant",
      rows: [
        { pageUrl: "https://example.com/", sessions: 7, keyEvents: 1 },
        {
          pageUrl: "https://example.com/shop?ref=nav",
          sessions: 1,
          keyEvents: 1,
        },
      ],
      sources: [
        {
          pageUrl: "https://example.com/",
          source: "chatgpt.com",
          sessions: 5,
          keyEvents: 1,
        },
        {
          pageUrl: "https://example.com/",
          source: "perplexity.ai",
          sessions: 2,
          keyEvents: 0,
        },
        {
          pageUrl: "https://example.com/shop?ref=nav",
          source: "chatgpt.com",
          sessions: 1,
          keyEvents: 1,
        },
      ],
      truncated: false,
    });
    // No AI Assistant rows is no data, not a guess from a referrer list.
    expect(normalizeGa4LandingPages(aiQuery, sourced([]))).toEqual({
      channel: "ai_assistant",
      rows: [],
      sources: [],
      truncated: false,
    });
    // A row cut by the limit makes the page sums a floor.
    expect(
      normalizeGa4LandingPages(aiQuery, {
        ...sourced([["/", "chatgpt.com", "5", "1"]]),
        rowCount: 300,
      }).truncated,
    ).toBe(true);
  });

  it("leaves out pages that share a path on another host", () => {
    const plan = ga4LandingPlan({
      ...query,
      pageUrls: [
        "https://example.com/",
        "https://blog.example.com/",
        "https://example.com/shop?ref=nav",
      ],
    });
    expect(plan.query.pageUrls).toEqual(["https://example.com/shop?ref=nav"]);
    expect(plan.skippedUrls).toEqual([
      "https://example.com/",
      "https://blog.example.com/",
    ]);
    expect(ga4LandingPlan(query)).toEqual({
      query,
      skippedUrls: [],
    });
    // The left-out pages stay named in the stored read, apart from pages without sessions.
    const landing = normalizeGa4LandingPages(
      plan.query,
      report([["/shop?ref=nav", "4", "1"]]),
      plan.skippedUrls,
    );
    expect(landing.skippedUrls).toEqual(plan.skippedUrls);
    expect(
      normalizeGa4LandingPages(query, report([["/", "4", "1"]])),
    ).not.toHaveProperty("skippedUrls");
  });
});

it("reads views and engagement of the same Organic Search landing sessions, and preserves measured zero", () => {
  const names = [
    "sessions",
    "keyEvents",
    "userEngagementDuration",
    "screenPageViews",
  ];
  expect(ga4LandingPageArguments(query).metrics).toEqual(
    names.map((name) => ({ name })),
  );
  const input = {
    dimensionHeaders: [{ name: "landingPagePlusQueryString" }],
    metricHeaders: names.map((name) => ({ name })),
    rows: [
      {
        dimensionValues: [{ value: "/" }],
        metricValues: [12, 1, 0, 15].map((value) => ({ value })),
      },
    ],
    rowCount: 1,
    metadata: { timeZone: "Europe/Oslo" },
  };
  expect(normalizeGa4LandingPages(query, input)).toMatchObject({
    timeZone: "Europe/Oslo",
    rows: [
      {
        pageUrl: query.pageUrls[0],
        sessions: 12,
        keyEvents: 1,
        engagementSeconds: 0,
        views: 15,
      },
    ],
  });
  expect(
    ga4LandingPageArguments({ ...query, channel: "ai_assistant" }).metrics,
  ).toEqual([{ name: "sessions" }, { name: "keyEvents" }]);
  expect(
    normalizeGa4LandingPages(query, { ...input, metadata: {} }).timeZone,
  ).toBeUndefined();
});

describe("organic market evidence", () => {
  const events = ["purchase"];
  const totals = {
    timeZone: "Europe/Berlin",
    rows: [{ pageUrl: query.pageUrls[0]!, event: "purchase", count: 7 }],
  };
  const split = {
    dimensionHeaders: [
      { name: "landingPagePlusQueryString" },
      { name: "eventName" },
      { name: "countryId" },
    ],
    metricHeaders: [{ name: "eventCount" }],
    metadata: { timeZone: "Europe/Berlin" },
    rowCount: 2,
    rows: [
      ["DE", "5"],
      ["ES", "2"],
    ].map(([value, count]) => ({
      dimensionValues: [{ value: "/" }, { value: "purchase" }, { value }],
      metricValues: [{ value: count }],
    })),
  };
  it("only keeps repeated completions with the same page, calendar and total", () => {
    expect(ga4OutcomeCountryArguments(query, events)).toMatchObject({
      dimensions: split.dimensionHeaders,
      metrics: split.metricHeaders,
    });
    expect(ga4OutcomeCountries(query, split, events, totals)).toEqual([
      { ...totals.rows[0], countries: [{ countryCode: "DE", count: 5 }] },
    ]);
    expect(
      ga4OutcomeCountries(
        query,
        { ...split, metadata: { timeZone: "UTC" } },
        events,
        totals,
      ),
    ).toEqual(totals.rows);
    expect(
      ga4OutcomeCountries(
        query,
        { ...split, rowCount: 1, rows: split.rows.slice(0, 1) },
        events,
        totals,
      ),
    ).toEqual(totals.rows);
  });
  it("rejects incomplete, privacy-thresholded or duplicate breakdowns", () => {
    for (const patch of [
      { rowCount: 3 },
      { metadata: { ...split.metadata, subjectToThresholding: true } },
      { rows: [split.rows[0], split.rows[0]] },
    ]) {
      expect(() =>
        ga4OutcomeCountries(query, { ...split, ...patch }, events, totals),
      ).toThrow();
    }
  });
});
