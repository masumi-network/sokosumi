import { describe, expect, it } from "vitest";
import { seoMarketSuggestions } from "./seo-market-suggestions";
import { seoTestWorkspace } from "./seo-test-fixture";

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
