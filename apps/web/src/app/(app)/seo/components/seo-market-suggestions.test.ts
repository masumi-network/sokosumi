import { describe, expect, it } from "vitest";
import { seoMarketSuggestions } from "./seo-market-suggestions";
import { seoTestKeyword, seoTestWorkspace } from "./seo-test-fixture";

const now = Date.parse("2026-12-24");
const page = { action: null, primaryLocale: "de", locales: ["de", "fr"] };
function site(
  entries: [string, number][] = [
    ["AT", 27],
    ["DE", 12],
  ],
) {
  const data = seoTestWorkspace();
  data.observations = [];
  data.searchConsolePropertyId = "sc-domain:example.com";
  data.searchBreakdown = {
    observationId: "current",
    propertyId: data.searchConsolePropertyId,
    from: "2026-11-20",
    to: "2026-12-20",
    observedAt: new Date(now),
    countries: {
      truncated: false,
      rowLimit: 10,
      rows: entries.map(([key, clicks]) => ({
        key,
        clicks,
        impressions: 100,
        ctr: clicks / 100,
        averagePosition: 2,
      })),
    },
  };
  return data;
}
describe("SEO market suggestions", () => {
  it("uses the current site's country split to refine a language but keeps a page's explicit region", () => {
    const data = site();
    expect(
      seoMarketSuggestions(data, page, undefined, now).origin,
    ).toMatchObject({
      source: "traffic",
      market: { countryCode: "AT", languageCode: "de" },
    });
    expect(
      seoMarketSuggestions(
        data,
        { ...page, primaryLocale: "de-DE" },
        undefined,
        now,
      ).origin.market.countryCode,
    ).toBe("DE");
  });
  it("does not give a different property, an old window or a mixed scope a vote", () => {
    const data = site();
    expect(
      seoMarketSuggestions(data, page, undefined, now, "sc-domain:other.com")
        .top,
    ).toBeUndefined();
    expect(
      seoMarketSuggestions(data, page, undefined, now + 90 * 86400000).top,
    ).toBeUndefined();
    data.pages.push({
      ...data.pages[0],
      id: "second",
      url: "https://other.com/",
    });
    data.scope.pageIds.push("second");
    expect(
      seoMarketSuggestions(data, page, undefined, now).top,
    ).toBeUndefined();
  });
  it("does not promote a tied, tiny or unrelated audience, or call the runner-up the traffic leader", () => {
    const tied = seoMarketSuggestions(
      site([
        ["AT", 7],
        ["DE", 7],
      ]),
      page,
      undefined,
      now,
    );
    expect(tied.top).toBeUndefined();
    expect(tied.origin.source).toBe("page");
    expect(
      seoMarketSuggestions(site([["AT", 2]]), page, undefined, now).origin
        .source,
    ).toBe("page");
    const other = seoMarketSuggestions(
      site([
        ["JP", 60],
        ["AT", 13],
      ]),
      page,
      undefined,
      now,
    );
    expect(other.origin.market.countryCode).toBe("DE");
    expect(other.top?.key).toBe("JP");
    expect(other.options.some((o) => o.countryCode === "JP")).toBe(false);
  });
  it("uses a single matching shipping destination over clicks outside it", () => {
    const result = seoMarketSuggestions(
      site(),
      { ...page, shippingCountries: ["CH"] },
      undefined,
      now,
    );
    expect(result.origin).toMatchObject({
      source: "shipping",
      market: { countryCode: "CH", languageCode: "de" },
    });
  });
});

it("does not promote two clicks and gives matching purchase evidence precedence over more clicks", () => {
  const data = site();
  expect(
    seoMarketSuggestions(site([["ES", 2]]), page, undefined, now).top,
  ).toBeUndefined();
  const url = data.pages[0].url;
  const goal = {
    ...page,
    action: "buy" as const,
    marketOutcomes: {
      propertyId: "properties/4",
      action: "buy" as const,
      from: "2026-11-20",
      to: "2026-12-20",
      countries: [{ countryCode: "CH", count: 6 }],
    },
  };
  const result = seoMarketSuggestions(
    data,
    goal,
    url,
    now,
    undefined,
    "properties/4",
  );
  expect(result.origin).toMatchObject({
    source: "outcomes",
    market: { countryCode: "CH" },
  });
  expect(
    seoMarketSuggestions(data, goal, url, now, undefined, "properties/5").origin
      .source,
  ).toBe("page");
  expect(
    seoMarketSuggestions(
      data,
      {
        ...goal,
        marketAdvice: [
          { countryCode: "AT", languageCode: "de", reason: "traffic" },
        ],
      },
      url,
      now,
      undefined,
      "properties/5",
    ).origin.source,
  ).toBe("traffic");
  expect(
    seoMarketSuggestions(
      data,
      goal,
      url,
      now,
      undefined,
      "properties/4",
      "read",
    ).origin.source,
  ).not.toBe("outcomes");
  expect(
    seoMarketSuggestions(
      data,
      goal,
      url,
      now + 40 * 86400000,
      undefined,
      "properties/4",
    ).origin.source,
  ).not.toBe("outcomes");
  expect(
    seoMarketSuggestions(
      data,
      { ...goal, shippingCountries: ["DE"] },
      url,
      now,
      undefined,
      "properties/4",
    ).origin.market.countryCode,
  ).toBe("DE");
});
it("ranks approved markets using direct-fit buying demand once per term and never adds a market on volume alone", () => {
  const data = site([]);
  const keyword = seoTestKeyword({
    countryCode: "DE",
    languageCode: "de",
    fit: "direct",
    conversion: "high",
    observedAt: new Date(now),
    volume: 200,
  });
  data.keywords = [
    keyword,
    { ...keyword, device: "mobile" },
    { ...keyword, keyword: "books", fit: "partial", volume: 50000 },
    { ...keyword, keyword: "history", conversion: "low" },
    { ...keyword, keyword: "other", pageUrl: "https://other.com/" },
  ];
  const result = seoMarketSuggestions(
    data,
    {
      ...page,
      action: "buy",
      marketAdvice: [
        { countryCode: "AT", languageCode: "de", reason: "shipping" },
        { countryCode: "DE", languageCode: "de", reason: "shipping" },
      ],
    },
    data.pages[0].url,
    now,
  );
  expect(result.advice.map((m) => [m.countryCode, m.volume])).toEqual([
    ["DE", 200],
    ["AT", 0],
  ]);
});

it("keeps Germany and Spain available when Austrian traffic leads for German", () => {
  const suggestion = {
    action: null,
    primaryLocale: "en-US",
    locales: ["en-US", "de", "es"],
  };
  const result = seoMarketSuggestions(site(), suggestion, undefined, now);
  expect(result.origin.market.countryCode).toBe("US");
  expect(result.alternatives.map((m) => m.countryCode).sort()).toEqual([
    "AT",
    "DE",
    "ES",
    "US",
  ]);
  expect(
    seoMarketSuggestions(
      site(),
      { ...suggestion, shippingCountries: ["US", "DE"] },
      undefined,
      now,
    )
      .alternatives.map((m) => m.countryCode)
      .sort(),
  ).toEqual(["DE", "US"]);
});
