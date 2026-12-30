import type { ProjectSeoMetric } from "@sokosumi/core-client";
import {
  SEO_STATISTICS_QUERY_FAILED_NOTE,
  SEO_STATISTICS_QUERY_ROWS_UNAVAILABLE_NOTE,
} from "@sokosumi/utils";
import { describe, expect, it } from "vitest";
import {
  latestSeoMeasurements,
  savedSeoStatistics,
  seoChartMarkers,
  seoCheckPeriod,
  seoCoverageIsNews,
  seoDatePreset,
  seoDefaultMetric,
  seoMatchingProperty,
  seoQueryPeriod,
  seoSearchTraffic,
  seoStatisticsPeriod,
} from "./seo-statistics-model";

function metric(change: Partial<ProjectSeoMetric> = {}): ProjectSeoMetric {
  return {
    id: "views",
    key: "page_views",
    label: "Page views",
    unit: "count",
    source: "ga4",
    propertyId: "properties/123",
    value: 100,
    from: "2026-10-01",
    to: "2026-10-28",
    timeZone: "UTC",
    channel: "all",
    observedAt: new Date("2026-10-29T10:00:00Z"),
    coverage: "complete",
    points: [],
    notes: [],
    ...change,
  };
}

describe("SEO statistics presentation", () => {
  it("keeps one source snapshot without mixing old periods, properties or organic totals", () => {
    const latest = metric();
    const users = metric({ id: "users", key: "active_users" });
    const otherSource = metric({
      id: "clicks",
      source: "search_console",
      propertyId: "sc-domain:example.com",
    });
    expect(
      latestSeoMeasurements([
        metric({
          id: "old-period",
          observedAt: new Date("2026-10-28T10:00:00Z"),
          from: "2026-09-01",
        }),
        latest,
        users,
        otherSource,
        metric({ id: "other-property", propertyId: "properties/456" }),
        metric({ id: "organic", channel: "organic" }),
      ]).map((item) => item.id),
    ).toEqual(["views", "users", "clicks"]);
    expect(savedSeoStatistics([latest])).toMatchObject({
      source: "ga4",
      propertyId: "properties/123",
    });
  });

  it("returns complete UTC days across month and leap-day boundaries", () => {
    expect(seoStatisticsPeriod(7, new Date("2024-03-02T00:01:00Z"))).toEqual({
      from: "2024-02-24",
      to: "2024-03-01",
    });
  });

  it("restores the selected cached property with its actual collection date", () => {
    const original = metric();
    const cached = {
      ...original,
      selectedAt: new Date("2026-10-31T10:00:00Z"),
    };
    const later = metric({
      propertyId: "properties/456",
      observedAt: new Date("2026-10-30T10:00:00Z"),
    });
    expect(latestSeoMeasurements([later, cached])).toEqual([cached]);
    expect(savedSeoStatistics([later, cached])?.observedAt).toEqual(
      original.observedAt,
    );
  });

  it("chooses the Search Console property that holds the page, and guesses nothing on a tie", () => {
    const property = (id: string, name = id) => ({ id, name });
    const page = "https://shop.example.com/boots";
    const choose = (ids: string[], url: string | undefined = page) =>
      seoMatchingProperty(
        "search_console",
        ids.map((id) => property(id)),
        url,
      );
    // Even one property must cover the selected page.
    expect(choose(["sc-domain:other.org"])).toBe("");
    expect(
      choose(["sc-domain:www.example.com"], "https://www.example.com/"),
    ).toBe("sc-domain:www.example.com");
    // The domain property covers every address of the site: it beats the address prefix.
    expect(
      choose([
        "sc-domain:other.org",
        "https://shop.example.com/",
        "sc-domain:example.com",
      ]),
    ).toBe("sc-domain:example.com");
    // The closer domain wins, and "ample.com" is no parent of "example.com".
    expect(
      choose(["sc-domain:example.com", "sc-domain:shop.example.com"]),
    ).toBe("sc-domain:shop.example.com");
    expect(choose(["sc-domain:ample.com", "sc-domain:other.org"])).toBe("");
    // Without a domain property the longest address prefix that holds the page wins.
    expect(
      choose([
        "https://shop.example.com/",
        "https://shop.example.com/boots",
        "http://shop.example.com/",
      ]),
    ).toBe("https://shop.example.com/boots");
    expect(choose(["sc-domain:a.com", "sc-domain:b.com"], undefined)).toBe("");
  });

  it("matches URL-prefix properties by origin and normalized property URL", () => {
    const choose = (id: string, page: string) =>
      seoMatchingProperty("search_console", [{ id, name: id }], page);
    expect(choose("https://example.com", "https://example.com.au/guide")).toBe(
      "",
    );
    for (const id of [
      "https://EXAMPLE.com/",
      "https://example.com:443/",
      "https://example.com",
    ]) {
      expect(choose(id, "https://example.com/guide")).toBe(id);
    }
  });

  it("chooses the one Google Analytics property that names the host", () => {
    const properties = [
      { id: "properties/1", name: "Blog" },
      { id: "properties/2", name: "Example.com shop" },
    ];
    const choose = (list = properties) =>
      seoMatchingProperty("ga4", list, "https://www.example.com/");
    expect(choose()).toBe("properties/2");
    expect(
      choose([...properties, { id: "properties/3", name: "example.com old" }]),
    ).toBe("");
    expect(choose([properties[0], { id: "properties/4", name: "App" }])).toBe(
      "",
    );
    // A name with a longer host is another site, not this one.
    for (const name of [
      "staging.example.com",
      "myexample.com",
      "example.com.au",
      "example.community",
    ])
      expect(choose([properties[0], { id: "properties/5", name }])).toBe("");
    expect(
      choose([properties[0], { id: "properties/6", name: "www.example.com." }]),
    ).toBe("properties/6");
    // "www." inside a name is part of the name.
    expect(
      seoMatchingProperty(
        "ga4",
        [properties[0], { id: "properties/7", name: "awww.com" }],
        "https://awww.com/",
      ),
    ).toBe("properties/7");
    // One property is no proof: the sync must not collect another site's visits.
    expect(choose([properties[0]])).toBe("");
    expect(choose([{ id: "properties/8", name: "example-staging" }])).toBe("");
    // A page address with no host names no property, and the search for it ends.
    expect(seoMatchingProperty("ga4", properties, "https://www./")).toBe("");
  });
});

describe("seoCoverageIsNews", () => {
  // A healthy Search Console sync as Core stores it: two notes, no loss.
  const usual = [
    "Search Console final data can omit recent dates and privacy-filtered observations.",
    "Query rows omit anonymized queries, so they can add up to less than the page totals.",
  ];
  const sync = (source: string, coverage: string, notes = usual) => ({
    source,
    coverage,
    notes,
  });
  it("flags a lost Search Console query and any other source's gap, not Google's usual filtering", () => {
    expect(seoCoverageIsNews(sync("search_console", "partial"))).toBe(false);
    for (const lost of [
      SEO_STATISTICS_QUERY_FAILED_NOTE,
      SEO_STATISTICS_QUERY_ROWS_UNAVAILABLE_NOTE,
    ])
      expect(
        seoCoverageIsNews(sync("search_console", "partial", [usual[0], lost])),
      ).toBe(true);
    expect(seoCoverageIsNews(sync("ga4", "partial", []))).toBe(true);
    expect(seoCoverageIsNews(sync("search_console", "unavailable"))).toBe(true);
    expect(seoCoverageIsNews(sync("ga4", "complete", []))).toBe(false);
  });
});

describe("seoQueryPeriod", () => {
  const source = {
    observationId: "sync-a",
    from: "2026-10-11",
    to: "2026-11-07",
  };
  const search = (sync: string) =>
    metric({
      id: `${sync}:clicks`,
      source: "search_console",
      from: source.from,
      to: source.to,
      points: [
        // Google left out the quiet first days; the rows still start on the requested day.
        { date: "2026-10-13", value: 1 },
        { date: "2026-11-06", value: 0 },
        { date: "2026-11-07", value: null },
      ],
    });

  it("ends the rows' period on the last day Google reported for the same read", () => {
    expect(seoQueryPeriod(source, [search("sync-a")])).toEqual({
      from: source.from,
      to: "2026-11-06",
    });
  });

  it("keeps the requested period when the saved totals come from another read", () => {
    expect(seoQueryPeriod(source, [search("sync-b")])).toEqual({
      from: source.from,
      to: source.to,
    });
  });

  it.each([
    {
      from: "2026-01-01",
      to: "2026-01-02",
      beforeFrom: "2025-12-30",
      beforeTo: "2025-12-31",
      end: "2026-01-02",
    },
    // The requested end is not settled yet: the comparison retains only one current day.
    {
      from: "2026-01-01",
      to: "2026-01-04",
      beforeFrom: "2025-12-31",
      beforeTo: "2025-12-31",
      end: "2026-01-01",
    },
    // UTC calendar arithmetic keeps the leap day and crosses the month boundary.
    {
      from: "2024-02-28",
      to: "2024-03-02",
      beforeFrom: "2024-02-24",
      beforeTo: "2024-02-27",
      end: "2024-03-02",
    },
  ])(
    "retains the settled endpoint $end for a quiet period from $from to $to",
    ({ from, to, beforeFrom, beforeTo, end }) => {
      const clicks = metric({
        id: "sync-a:clicks",
        key: "clicks",
        source: "search_console",
        from,
        to,
        points: [{ date: from, value: 2 }],
        previous: { from: beforeFrom, to: beforeTo, value: 3 },
      });
      const metrics = [
        clicks,
        { ...clicks, id: "sync-a:impressions", key: "impressions", value: 20 },
      ];
      const period = { from, to: end };
      expect(
        seoQueryPeriod({ observationId: "sync-a", from, to }, metrics),
      ).toEqual(period);
      expect(seoSearchTraffic(metrics)?.period).toEqual(period);
    },
  );
});

describe("seoDefaultMetric", () => {
  const points = (values: (number | null)[]) =>
    values.map((value, day) => ({ date: `2026-10-1${day}`, value }));

  it("opens on the count with the most days above zero", () => {
    const clicks = metric({ id: "clicks", points: points([1, 0, 0, 1]) });
    const impressions = metric({
      id: "impressions",
      points: points([3, 2, 0, 5]),
    });
    const position = metric({
      id: "position",
      unit: "position",
      points: points([2, 3, 4, 5]),
    });
    expect(seoDefaultMetric([clicks, impressions, position]).id).toBe(
      "impressions",
    );
  });

  it("opens a measured series when the first count has no daily readings", () => {
    const clicks = metric({ id: "clicks", points: points([null]) });
    const position = metric({
      id: "position",
      unit: "position",
      points: points([4]),
    });
    expect(seoDefaultMetric([clicks, position]).id).toBe("position");
    const impressions = metric({ id: "impressions", points: points([0]) });
    expect(seoDefaultMetric([clicks, impressions, position]).id).toBe(
      "impressions",
    );
  });

  it("keeps the first count when counts tie, and the first metric without counts", () => {
    const clicks = metric({ id: "clicks", points: points([1]) });
    const impressions = metric({ id: "impressions", points: points([4]) });
    expect(seoDefaultMetric([clicks, impressions]).id).toBe("clicks");
    const ratio = metric({ id: "ctr", unit: "ratio" });
    expect(seoDefaultMetric([ratio]).id).toBe("ctr");
  });
});

describe("seoChartMarkers", () => {
  const item = (
    kind: "page_change" | "check" | "audit",
    at: string,
    title: string,
    observationId: string | null = null,
  ) => ({
    id: title,
    kind,
    title,
    at: new Date(at),
    pageIds: [],
    observationId,
    taskId: null,
    status: "recorded",
    detail: "",
  });

  it("marks page changes and audits on their day in the metric's time zone, and leaves routine checks out", () => {
    const workspace = {
      timeline: [
        item("page_change", "2026-10-05T03:00:00Z", "New title"),
        item("check", "2026-10-05T03:00:00Z", "Check finished", "check-1"),
        item("audit", "2026-10-08T12:00:00Z", "SEO audit imported", "audit-1"),
        // An audit still running has no results to mark.
        item("audit", "2026-10-09T12:00:00Z", "Requested"),
      ],
      // The audit read the site two days before its report was saved.
      observations: [
        { id: "audit-1", observedAt: new Date("2026-10-06T12:00:00Z") },
      ],
      actions: [],
    } as unknown as Parameters<typeof seoChartMarkers>[0];
    // 03:00 UTC is still the evening before in California.
    expect(seoChartMarkers(workspace, "America/Los_Angeles")).toEqual([
      { date: "2026-10-04", kind: "change", label: "New title" },
      { date: "2026-10-06", kind: "audit", label: "" },
    ]);
    expect(seoChartMarkers(workspace, "not_determined")[0]).toEqual({
      date: "2026-10-05",
      kind: "change",
      label: "New title",
    });
  });

  it("marks the day a Task completed an action and the day a check confirmed it", () => {
    const action = (change: Record<string, unknown>) => ({
      title: "Shorten the title",
      ...change,
    });
    const workspace = {
      timeline: [],
      observations: [],
      actions: [
        action({
          completedAt: new Date("2026-10-07T09:00:00Z"),
          verifiedAt: new Date("2026-10-09T09:00:00Z"),
        }),
        // Open work has no day to mark yet.
        action({ title: "Add a description" }),
      ],
    } as unknown as Parameters<typeof seoChartMarkers>[0];
    expect(seoChartMarkers(workspace, "UTC")).toEqual([
      { date: "2026-10-07", kind: "task", label: "Shorten the title" },
      { date: "2026-10-09", kind: "verified", label: "Shorten the title" },
    ]);
  });

  it("attaches comparable runDiff details to audit markers and emits fixed markers when issues were fixed", () => {
    const issue = (title: string) => ({
      rowId: title,
      title,
      pageUrl: "https://example.com/",
      device: "mobile" as const,
      severity: "major" as const,
    });
    const workspace = {
      timeline: [
        item("audit", "2026-10-08T12:00:00Z", "Full audit", "audit-1"),
        item("audit", "2026-10-12T12:00:00Z", "Full audit", "audit-2"),
      ],
      observations: [
        { id: "audit-1", observedAt: new Date("2026-10-07T02:00:00Z") },
        { id: "check-2", observedAt: new Date("2026-10-10T12:00:00Z") },
        { id: "audit-2", observedAt: new Date("2026-10-12T12:00:00Z") },
      ],
      actions: [],
      runs: [
        // Comparable audit run that fixed 2 issues and added 1: enriches audit AND emits fixed marker.
        {
          observationId: "audit-1",
          kind: "full_audit",
          observedAt: new Date("2026-10-07T02:00:00Z"),
          issues: 5,
          seconds: 30,
          runDiff: {
            from: new Date("2026-10-01T12:00:00Z"),
            to: new Date("2026-10-07T02:00:00Z"),
            comparable: true,
            new: [issue("Duplicate H1")],
            newCount: 1,
            fixed: [
              issue("Missing meta description"),
              issue("Broken canonical"),
            ],
            fixedCount: 2,
            stillOpen: [],
            stillOpenCount: 4,
            notCheckedAgain: 0,
            notCheckedBefore: 0,
            numbers: {
              issues: { from: 6, to: 5 },
              moves: [],
              moveCount: 0,
            },
          },
        },
        // Routine page check that fixed 1 issue: emits fixed marker using the single issue title.
        {
          observationId: "check-2",
          kind: "page_check",
          observedAt: new Date("2026-10-10T12:00:00Z"),
          issues: 4,
          seconds: 12,
          runDiff: {
            from: new Date("2026-10-07T02:00:00Z"),
            to: new Date("2026-10-10T12:00:00Z"),
            comparable: true,
            new: [],
            newCount: 0,
            fixed: [issue("Duplicate H1")],
            fixedCount: 1,
            stillOpen: [],
            stillOpenCount: 4,
            notCheckedAgain: 0,
            notCheckedBefore: 0,
            numbers: {
              issues: { from: 5, to: 4 },
              moves: [],
              moveCount: 0,
            },
          },
        },
        // Non-comparable run: neither enriches audit nor emits fixed marker.
        {
          observationId: "audit-2",
          kind: "full_audit",
          observedAt: new Date("2026-10-12T12:00:00Z"),
          issues: 4,
          seconds: 25,
          runDiff: {
            from: new Date("2026-10-10T12:00:00Z"),
            to: new Date("2026-10-12T12:00:00Z"),
            comparable: false,
            reason: "pages" as const,
            new: [],
            newCount: 0,
            fixed: [issue("Ignored fix")],
            fixedCount: 1,
            stillOpen: [],
            stillOpenCount: 4,
            notCheckedAgain: 0,
            notCheckedBefore: 0,
            numbers: {
              issues: { from: 4, to: 4 },
              moves: [],
              moveCount: 0,
            },
          },
        },
      ],
    } as unknown as Parameters<typeof seoChartMarkers>[0];

    expect(seoChartMarkers(workspace, "America/Los_Angeles")).toEqual([
      {
        date: "2026-10-06",
        kind: "audit",
        label: "",
        detail: {
          summary: "Full audit",
          fixed: ["Missing meta description", "Broken canonical"],
          fixedTotal: 2,
          added: ["Duplicate H1"],
          addedTotal: 1,
          issueDelta: { from: 6, to: 5 },
          observationId: "audit-1",
        },
      },
      {
        date: "2026-10-12",
        kind: "audit",
        label: "",
      },
      {
        date: "2026-10-06",
        kind: "fixed",
        label: "2 fixed",
        detail: {
          summary: "Full audit",
          fixed: ["Missing meta description", "Broken canonical"],
          fixedTotal: 2,
          added: ["Duplicate H1"],
          addedTotal: 1,
          issueDelta: { from: 6, to: 5 },
          observationId: "audit-1",
        },
      },
      {
        date: "2026-10-10",
        kind: "fixed",
        label: "Duplicate H1",
        detail: {
          fixed: ["Duplicate H1"],
          fixedTotal: 1,
          added: [],
          addedTotal: 0,
          issueDelta: { from: 5, to: 4 },
          observationId: "check-2",
        },
      },
    ]);
  });

  it("leaves a comparison of some of the pages out of the chart: its totals are not the site's", () => {
    const workspace = {
      timeline: [],
      observations: [
        { id: "check-1", observedAt: new Date("2026-10-10T12:00:00Z") },
      ],
      actions: [],
      runs: [
        {
          observationId: "check-1",
          kind: "page_check",
          observedAt: new Date("2026-10-10T12:00:00Z"),
          issues: 0,
          seconds: 12,
          runDiff: {
            from: new Date("2026-10-07T02:00:00Z"),
            to: new Date("2026-10-10T12:00:00Z"),
            comparable: true,
            pages: { compared: 1, selected: 2 },
            new: [],
            newCount: 0,
            fixed: [
              {
                rowId: "A",
                title: "Duplicate H1",
                pageUrl: "https://example.com/",
                device: null,
                severity: "major",
              },
            ],
            fixedCount: 1,
            stillOpen: [],
            stillOpenCount: 0,
            notCheckedAgain: 0,
            notCheckedBefore: 0,
            numbers: { issues: { from: 1, to: 0 }, moves: [], moveCount: 0 },
          },
        },
      ],
    } as unknown as Parameters<typeof seoChartMarkers>[0];
    expect(seoChartMarkers(workspace, "UTC")).toEqual([]);
  });
});

describe("seoDatePreset", () => {
  const now = new Date("2026-11-13T10:00:00Z");

  it("names the quick choice a period is, ending today", () => {
    expect(seoDatePreset({ from: "2026-10-17", to: "2026-11-13" }, now)).toBe(
      28,
    );
    expect(seoDatePreset({ from: "2026-11-07", to: "2026-11-13" }, now)).toBe(
      7,
    );
    // A sync's period ends yesterday; a quick choice of checks keeps today's check in view.
    expect(seoCheckPeriod(7, now)).toEqual({
      from: "2026-11-07",
      to: "2026-11-13",
    });
  });

  it("gives null for a typed period, an open end, or a quick choice of an earlier day", () => {
    expect(seoDatePreset({ from: "2026-10-16", to: "2026-11-13" }, now)).toBe(
      null,
    );
    expect(seoDatePreset({ from: "2026-11-07", to: null }, now)).toBe(null);
    // Chosen yesterday: today it covers other days, so no button shows it as chosen.
    expect(seoDatePreset({ from: "2026-11-06", to: "2026-11-12" }, now)).toBe(
      null,
    );
  });
});
