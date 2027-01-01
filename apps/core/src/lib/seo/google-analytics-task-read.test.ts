import { describe, expect, it } from "vitest";
import type { Ga4TaskReport } from "@/schemas/seo-task-google-analytics.schema";
import {
  ga4TaskFunnelArguments,
  ga4TaskFunnelReplyBody,
  ga4TaskToolArguments,
} from "./google-analytics-task-read";

const property = "properties/123";
const report: Ga4TaskReport = {
  dateRanges: [{ startDate: "2026-10-25", endDate: "2026-10-28" }],
  dimensions: [{ name: "landingPage" }],
  metrics: [{ name: "sessions" }, { name: "keyEvents" }],
  offset: 0,
  limit: 10,
  dimensionFilter: {
    filter: { fieldName: "landingPage", inListFilter: { values: ["/"] } },
  },
};

function expectedPair(
  hostname: string,
  values: string[],
  fieldName = "landingPagePlusQueryString",
) {
  return {
    andGroup: {
      expressions: [
        {
          filter: { fieldName, inListFilter: { values, caseSensitive: true } },
        },
        {
          filter: {
            fieldName: "hostName",
            stringFilter: {
              value: hostname,
              matchType: "EXACT",
              caseSensitive: true,
            },
          },
        },
      ],
    },
  };
}

describe("GA4 Task report scope", () => {
  it("binds the landing path to the exact frozen hostname, including its subdomain", () => {
    const args = ga4TaskToolArguments(report, property, [
      "https://SHOP.example.com:8443/",
    ]);
    expect(args.dimensionFilter).toEqual(
      expectedPair("shop.example.com", ["/"], "landingPage"),
    );
  });

  it("keeps the approved paths paired with their hosts when a batch spans apex and www", () => {
    const channel = {
      filter: {
        fieldName: "sessionDefaultChannelGroup",
        stringFilter: { matchType: "EXACT", value: "Organic Search" },
      },
    } as const;
    const query: Ga4TaskReport = {
      ...report,
      dimensions: [{ name: "landingPagePlusQueryString" }],
      dimensionFilter: {
        andGroup: {
          expressions: [
            {
              filter: {
                fieldName: "landingPagePlusQueryString",
                inListFilter: { values: ["/", "/de?lang=de", "/shop"] },
              },
            },
            channel,
          ],
        },
      },
    };
    const urls = [
      "https://example.com/",
      "https://www.example.com/de/?lang=de",
      "https://example.com/shop",
    ];
    const args = ga4TaskToolArguments(query, property, urls);
    expect(args.dimensionFilter).toEqual({
      andGroup: {
        expressions: [
          {
            orGroup: {
              expressions: [
                expectedPair("example.com", ["/", "/shop"]),
                expectedPair("www.example.com", ["/de?lang=de"]),
              ],
            },
          },
          channel,
        ],
      },
    });
    expect(() =>
      ga4TaskToolArguments(query, property, [
        urls[0]!,
        "https://www.example.com/de?lang=en",
        urls[2]!,
      ]),
    ).toThrow(expect.objectContaining({ status: 422 }));
  });

  it("refuses ambiguous hosts, unapproved pages and unfiltered page dimensions", () => {
    const urls = ["https://example.com/"];
    expect(() =>
      ga4TaskToolArguments(report, property, [
        ...urls,
        "https://www.example.com/",
      ]),
    ).toThrow(expect.objectContaining({ status: 422 }));
    for (const patch of [
      { dimensionFilter: undefined },
      {
        dimensionFilter: {
          filter: {
            fieldName: "landingPage",
            inListFilter: { values: ["//"] },
          },
        },
      },
      { dimensions: [{ name: "pagePath" }] },
      { orderBys: [{ dimension: { dimensionName: "pagePath" } }] },
      {
        dimensionFilter: {
          filter: {
            fieldName: "landingPage",
            inListFilter: { values: ["/", "/de"] },
          },
        },
      },
      {
        dimensionFilter: {
          filter: {
            fieldName: "landingPage",
            stringFilter: { matchType: "BEGINS_WITH", value: "/" },
          },
        },
      },
    ] satisfies Partial<Ga4TaskReport>[])
      expect(() =>
        ga4TaskToolArguments({ ...report, ...patch }, property, urls),
      ).toThrow(expect.objectContaining({ status: 422 }));
  });

  it("leaves an explicitly approved property total unfiltered", () => {
    const totals = { ...report, dimensions: [], dimensionFilter: undefined };
    expect(ga4TaskToolArguments(totals, property, null)).not.toHaveProperty(
      "dimensionFilter",
    );
  });
});

describe("GA4 Task funnel", () => {
  const page = "https://www.example.com/signup";
  const steps = [
    { type: "page" as const, url: page },
    { type: "event" as const, name: "sign_up" },
  ];
  const dateRange = { startDate: "2026-10-01", endDate: "2026-10-28" };
  const args = (asked: typeof steps | [(typeof steps)[1]], wide = false) =>
    ga4TaskFunnelArguments({ dateRange, steps: asked }, property, [page], wide);
  const reply = (names: string[], users: string[]) => ({
    funnelTable: {
      dimensionHeaders: [{ name: "funnelStepName" }],
      metricHeaders: [
        { name: "activeUsers" },
        { name: "funnelStepAbandonments" },
      ],
      rows: names.map((value, index) => ({
        dimensionValues: [{ value }],
        metricValues: [{ value: users[index] }, { value: "1" }],
      })),
    },
  });

  it("limits each page step to its audit host and path", () => {
    expect(args(steps)).toMatchObject({
      property,
      dateRanges: [dateRange],
      funnel: {
        steps: [
          {
            filterExpression: {
              andGroup: {
                expressions: [
                  {
                    funnelFieldFilter: {
                      fieldName: "hostName",
                      inListFilter: { values: ["www.example.com"] },
                    },
                  },
                  {
                    funnelFieldFilter: {
                      fieldName: "unifiedPagePathScreen",
                      inListFilter: { values: ["/signup", "/signup/"] },
                    },
                  },
                ],
              },
            },
          },
          {
            filterExpression: { funnelEventFilter: { eventName: "sign_up" } },
          },
        ],
      },
    });
  });

  it("refuses a page outside the audit always, and events alone without the property grant", () => {
    const foreign = [
      { type: "page" as const, url: "https://www.example.com/private" },
      steps[1]!,
    ] as typeof steps;
    expect(() => args(foreign)).toThrow();
    expect(() => args(foreign, true)).toThrow();
    const eventsOnly = [steps[1], steps[1]] as unknown as typeof steps;
    expect(() => args(eventsOnly)).toThrow();
    const eventFirst = steps.toReversed() as unknown as typeof steps;
    expect(() => args(eventFirst)).toThrow();
    expect(() => args(eventFirst, true)).not.toThrow();
    expect(() => args(eventsOnly, true)).not.toThrow();
  });

  it("matches rows to steps by number, and never reads a missing step as zero", () => {
    expect(
      ga4TaskFunnelReplyBody(
        reply(["2. Step 2", "1. Step 1"], ["3", "40"]),
        steps,
      ).body,
    ).toEqual({
      steps: [
        { type: "page", value: page, visitors: 40 },
        { type: "event", value: "sign_up", visitors: 3 },
      ],
      sampled: false,
    });
    expect(
      ga4TaskFunnelReplyBody(reply(["1. Step 1"], ["40"]), steps).body,
    ).toMatchObject({ steps: [{ visitors: 40 }, { visitors: null }] });
    expect(() =>
      ga4TaskFunnelReplyBody(reply(["Step 1"], ["40"]), steps),
    ).toThrow();
  });
});
