import { describe, expect, it, vi } from "vitest";
import { postLinkTagger, trackedPostLinks } from "@/lib/social-post-writing";
import { joinOutcomes, loadPostOutcomes } from "./cmo-outcomes";
import { computeCmoResults } from "./cmo-results.service";

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  account: vi.fn(),
  properties: vi.fn(),
}));
vi.mock("./cmo-seo-research.service", () => ({
  measurementAccount: mocks.account,
}));
vi.mock("./composio-integration-tools.service", () => ({
  listIntegrationTools: async () => [],
}));
vi.mock("./project-seo-statistics.service", () => ({
  propertyChoices: mocks.properties,
  readNativeSeoTool: mocks.read,
}));

const date = new Date("2026-12-11T02:00:00Z");
function post(id: string, views: number, clicks: number | null) {
  const site = "https://example.org";
  const tag = postLinkTagger(site, id, "x", date);
  return {
    id,
    provider: "x",
    text: tag("Buy " + site),
    firstComment: tag(site + "/buy?ref=organic#try", "comment"),
    planning: null,
    publishedAt: date,
    statistics: {
      fetchedAt: date.toISOString(),
      refreshAttemptedAt: date.toISOString(),
      error: null,
      metrics: {
        views,
        impressions: null,
        likes: null,
        comments: null,
        shares: null,
        saves: null,
        clicks,
      },
    },
  };
}
function row(dimensions: string[], metrics: string[]) {
  return {
    dimensionValues: dimensions.map((value) => ({ value })),
    metricValues: metrics.map((value) => ({ value })),
  };
}
describe("CMO offer outcomes", () => {
  it("queries the connected accounts only for the scoped posts and reporting period", async () => {
    mocks.account.mockImplementation(async (_id: string, provider: string) => ({
      provider,
    }));
    mocks.properties.mockResolvedValue({
      properties: [{ id: "properties/100" }],
    });
    mocks.read.mockImplementation(
      async (
        _account: unknown,
        slug: string,
        input: { metrics?: { name: string }[] },
      ) => {
        if (slug === "SHOPIFY_GET_ORDERS_WITH_FILTERS")
          return {
            data: {
              orders: [
                {
                  id: 1,
                  landing_site: "/?utm_content=post_one_comment_1",
                  currency: "USD",
                  financial_status: "paid",
                  total_price: "7.99",
                },
              ],
            },
          };
        return {
          data: {
            metricHeaders: input.metrics,
            rows:
              input.metrics?.length === 1
                ? [row(["post_one_body_1", "sign_up"], ["2"])]
                : [row(["post_one_body_1"], ["5", "2", "0"])],
          },
        };
      },
    );
    const result = await loadPostOutcomes(
      "bot",
      [post("one", 2, 1)],
      date,
      date,
    );
    expect(result.get("one")).toMatchObject({
      sessions: 5,
      signups: 2,
      orders: 1,
      revenue: 7.99,
    });
    expect(mocks.account).toHaveBeenCalledWith("bot", "google_analytics");
    expect(mocks.read).toHaveBeenCalledWith(
      { provider: "google_analytics" },
      "GOOGLE_ANALYTICS_RUN_REPORT",
      expect.objectContaining({
        property: "properties/100",
        dimensionFilter: {
          filter: {
            fieldName: "sessionManualAdContent",
            inListFilter: {
              values: ["post_one_body_1", "post_one_comment_1"],
              caseSensitive: true,
            },
          },
        },
      }),
      [],
    );
    expect(mocks.read).toHaveBeenCalledWith(
      { provider: "shopify" },
      "SHOPIFY_GET_ORDERS_WITH_FILTERS",
      expect.objectContaining({
        created_at_min: date.toISOString(),
        created_at_max: date.toISOString(),
        status: "any",
      }),
      [],
    );
  });
  it("offers a unique profile slot for an explicit link in bio and separates thread replies", () => {
    const site = "https://example.org";
    const item = {
      id: "one",
      createdAt: date,
      provider: "instagram",
      project: { websiteUrl: site },
      text: "Start with the link in our bio.",
    };
    expect(trackedPostLinks(item, site)).toEqual([
      {
        placement: "bio",
        utmContent: "post_one_bio_1",
        url:
          site +
          "/?utm_source=instagram&utm_medium=social&utm_campaign=cmo-2026-12&utm_content=post_one_bio_1",
      },
    ]);
    const tag = postLinkTagger(site, "one", "x", date, [
      "https://cal.com/booking",
    ]);
    expect(
      trackedPostLinks({
        ...item,
        provider: "x",
        threadParts: [{ text: tag("Book https://cal.com/booking", "thread1") }],
      }),
    ).toMatchObject([
      { placement: "thread1", utmContent: "post_one_thread1_1" },
    ]);
  });
  it("matches only the exact saved placement, counting Shopify once and named GA4 events independently of clicks", () => {
    const posts = [
      post("reach", 4100, 0),
      post("click", 2400, 38),
      post("sale", 0, null),
      post("signup", 10, 1),
      post("lead", 8, 1),
    ];
    const order = {
      id: "123",
      landing_site: "/buy?utm_content=post_sale_comment_1",
      financial_status: "paid",
      total_price: "38.95",
      currency: "EUR",
    };
    const outcomes = joinOutcomes(posts, {
      shopify: true,
      orders: [
        order,
        order,
        { ...order, id: 456, cancelled_at: "yesterday" },
        {
          ...order,
          id: 789,
          landing_site: "/buy?utm_content=post_click_body_2",
        },
      ],
      summary: {
        metricHeaders: ["sessions", "keyEvents", "purchaseRevenue"].map(
          (name) => ({ name }),
        ),
        metadata: { currencyCode: "EUR" },
        rows: [
          row(["post_sale_comment_1"], ["6", "2", "38.95"]),
          row(["post_sale_body_1"], ["2", "1", "0"]),
        ],
      },
      events: {
        metricHeaders: [{ name: "eventCount" }],
        rows: [
          row(["post_signup_comment_1", "sign_up"], ["3"]),
          row(["post_lead_body_1", "qualify_lead"], ["1"]),
          row(["post_click_comment_1", "page_view"], ["400"]),
          row(["post_reach_comment_11", "sign_up"], ["24"]),
        ],
      },
    });
    expect(outcomes.get("sale")).toMatchObject({
      sessions: 8,
      keyEvents: 3,
      orders: 1,
      revenue: 38.95,
      currency: "EUR",
    });
    expect(outcomes.get("sale")?.trackedLinks?.[1]).toMatchObject({
      revenue: 38.95,
      sessions: 6,
      placement: "comment",
    });
    expect(outcomes.get("sale")?.trackedLinks?.[0]?.revenue).toBeUndefined();
    expect(outcomes.get("click")?.signups).toBeUndefined();
    const result = computeCmoResults({ posts, searchConsole: null, outcomes });
    expect(result.social.topPosts.map((p) => p.id)).toEqual([
      "sale",
      "lead",
      "signup",
    ]);
    expect(result.social.posts?.map((p) => p.id)).toEqual([
      "sale",
      "lead",
      "signup",
      "click",
      "reach",
    ]);
  });
  it("keeps missing data unknown, ignores foreign tags and avoids adding different currencies", () => {
    const item = post("one", 0, 0);
    const orders = ["USD", "EUR"].map((currency) => ({
      currency,
      id: currency,
      financial_status: "paid",
      current_total_price: "10.99",
      utm_content: "post_one_body_1",
    }));
    const results = joinOutcomes([item], {
      orders,
      shopify: true,
      events: { metricHeaders: [{ name: "eventCount" }], rows: [] },
    }).get("one");
    expect(results?.orders).toBe(2);
    expect(results?.revenue).toBeUndefined();
    expect(results?.signups).toBeUndefined();
    expect(trackedPostLinks({ ...item, id: "two" })).toEqual([]);
  });
  it("does not award signups from truncated GA4 reports or invent views on sale-only rows", () => {
    const item = { ...post("one", 0, 0), statistics: null };
    const outcomes = joinOutcomes([item], {
      events: {
        metricHeaders: [{ name: "eventCount" }],
        rowCount: 401,
        rows: [row(["post_one_body_1", "sign_up"], ["12"])],
      },
      orders: [
        {
          currency: "USD",
          id: 1,
          financial_status: "paid",
          total_price: "45",
          utm_content: "post_one_body_1",
        },
      ],
    });
    const { social } = computeCmoResults({
      posts: [item],
      outcomes,
      searchConsole: null,
    });
    expect(social.topPosts[0]).toMatchObject({
      views: null,
      reactions: null,
      clicks: null,
      revenue: 45,
    });
    expect(social.topPosts[0]?.signups).toBeUndefined();
    expect(social.totalViews).toBeNull();
    expect(social.byNetwork[0]?.reactions).toBeNull();
  });
  it("uses GA4 purchase revenue alone when Shopify is absent", () => {
    const item = post("one", 0, 0);
    const outcomes = joinOutcomes([item], {
      summary: {
        metricHeaders: ["sessions", "keyEvents", "purchaseRevenue"].map(
          (name) => ({ name }),
        ),
        metadata: { currencyCode: "USD" },
        rows: [row(["post_one_body_1"], ["1", "1", "42"])],
      },
    });
    expect(outcomes.get("one")).toMatchObject({
      sessions: 1,
      keyEvents: 1,
      revenue: 42,
      currency: "USD",
    });
    expect(outcomes.get("one")?.signups).toBeUndefined();
  });
});
