import {
  SEO_STATISTICS_ANALYTICS_NO_AGGREGATE_NOTE,
  SEO_STATISTICS_ANALYTICS_THRESHOLDING_NOTE,
  SEO_STATISTICS_ANALYTICS_TIME_ZONE_NOTE,
  SEO_STATISTICS_ANALYTICS_TRUNCATED_NOTE,
  SEO_STATISTICS_QUERY_FAILED_NOTE,
  SEO_STATISTICS_QUERY_ROWS_ANONYMIZED_NOTE,
  SEO_STATISTICS_QUERY_ROWS_UNAVAILABLE_NOTE,
  SEO_STATISTICS_SEARCH_CONSOLE_FINAL_DATA_NOTE,
  seoStatisticsKeywordRowsCutNote,
  seoStatisticsKeywordsLeftOutNote,
  seoStatisticsQueryRowsCutNote,
} from "@sokosumi/utils";
import { describe, expect, it } from "vitest";
import {
  seoAuditGaps,
  seoCustomerAuditGaps,
  seoHelpContext,
  seoViewNarrowed,
} from "./seo-improve-model";
import {
  seoTestMetric,
  seoTestObservation,
  seoTestWorkspace,
} from "./seo-test-fixture";

describe("customer-facing limitations", () => {
  it.each([
    [false, ["noAnalytics"]],
    [true, ["noEvents"]],
    // Not read yet: neither claim is known to be true.
    [undefined, []],
  ])("names the analytics gap by the other sources (%s)", (other, expected) => {
    const { gaps } = seoHelpContext(seoTestWorkspace(), false, false, other);
    expect(
      gaps
        .map((gap) => gap.message)
        .filter((message) => ["noAnalytics", "noEvents"].includes(message)),
    ).toEqual(expected);
  });

  it("keeps indexing results distinct from missing search traffic, without a manual sync action", () => {
    const workspace = seoTestWorkspace();
    workspace.indexTriage = {
      assessments: [
        {
          taskId: "task",
          checkedAt: new Date("2026-11-16T08:00:00Z"),
          pageUrl: workspace.pages[0].url,
          status: "issue",
          report: true,
          reason: "Google could not fetch this page.",
          suggestedFix: "Repair the server error.",
          evidence: [],
        },
      ],
    };
    expect(seoCustomerAuditGaps(workspace)).toContainEqual({
      message: "noSearchTraffic",
      fix: null,
    });
    expect(
      seoCustomerAuditGaps(workspace).map((gap) => gap.message),
    ).not.toContain("noSearchConsole");
    workspace.indexTriage.assessments[0].status = "unavailable";
    workspace.indexTriage.assessments[0].report = false;
    expect(seoCustomerAuditGaps(workspace)).toContainEqual({
      message: "noSearchConsole",
      fix: "connect_search_console",
    });
    workspace.indexTriage.assessments[0] = {
      ...workspace.indexTriage.assessments[0],
      pageUrl: "https://another.example/private",
      status: "review",
    };
    expect(seoCustomerAuditGaps(workspace)).toContainEqual({
      message: "noSearchConsole",
      fix: "connect_search_console",
    });
  });

  it("recognizes a partial audit read with zero traffic only for the measured pages", () => {
    const workspace = seoTestWorkspace();
    const pageUrl = workspace.pages[0].url;
    const evidence = {
      taskId: "audit-run",
      propertyId: "sc-domain:example.com",
      from: new Date("2026-08-20"),
      to: new Date("2026-11-17"),
      pageUrls: [pageUrl],
      measuredPages: [
        { pageUrl, measuredUrl: pageUrl, basis: "unverified" as const },
      ],
      coverage: "partial" as const,
      clicks: 0,
      impressions: 0,
      ctr: null,
      averagePosition: null,
      previous: null,
      queries: { rows: [], truncated: false },
      opportunities: [],
    };
    workspace.auditSearchConsole = [evidence];
    const gaps = () =>
      seoCustomerAuditGaps(workspace).map((gap) => gap.message);
    expect(gaps()).not.toContain("noSearchConsole");
    workspace.auditSearchConsole = [
      { ...evidence, pageUrls: ["https://unrelated.example/"] },
    ];
    expect(gaps()).toContain("noSearchConsole");
  });

  it("keeps a statistics recovery action when a later truncated-data note has no action", () => {
    const workspace = seoTestWorkspace();
    workspace.metrics = [
      {
        ...seoTestMetric(),
        notes: ["Internal provider response could not be read"],
      },
    ];
    workspace.searchQueries = {
      observationId: "queries",
      propertyId: "sc-domain:example.com",
      from: "2026-01-01",
      to: "2026-01-02",
      timeZone: "UTC",
      observedAt: new Date("2026-01-03T00:00:00Z"),
      rows: [],
      truncated: true,
      rowLimit: 100,
    };
    expect(
      seoCustomerAuditGaps(workspace).filter(
        (gap) => gap.message === "statisticsIncomplete",
      ),
    ).toEqual([{ message: "statisticsIncomplete", fix: "sync" }]);
  });

  it("does not say no check ran when its first result exists only in run history", () => {
    const workspace = seoTestWorkspace();
    workspace.runs = [
      {
        observationId: "first-check",
        kind: "audit_full",
        observedAt: new Date("2026-01-03T00:00:00Z"),
        issues: 0,
        seconds: 600,
      },
    ];
    expect(
      seoCustomerAuditGaps(workspace).map((gap) => gap.message),
    ).not.toContain("noCheck");
  });
});

describe("seoAuditGaps", () => {
  it("asks a new audit to connect both sources and to run a first check", () => {
    expect(seoAuditGaps(seoTestWorkspace())).toEqual([
      { message: "noSearchConsole", fix: "connect_search_console" },
      { message: "noAnalytics", fix: "connect_ga4" },
      { message: "noCheck", fix: "run_check" },
    ]);
  });

  it("does not claim that no check ran where dates or a cut history hide checks", () => {
    const dated = seoTestWorkspace();
    dated.scope = { ...dated.scope, from: "2026-01-01" };
    const cut = seoTestWorkspace();
    cut.history = { limit: 200, limited: true, evidenceLimited: true };
    for (const workspace of [dated, cut])
      expect(seoAuditGaps(workspace).map((gap) => gap.message)).not.toContain(
        "noCheck",
      );
    // A cut of the syncs only hides no check.
    const syncsCut = seoTestWorkspace();
    syncsCut.observations = [];
    syncsCut.history = { limit: 200, limited: true, evidenceLimited: false };
    expect(seoAuditGaps(syncsCut).map((gap) => gap.message)).toContain(
      "noCheck",
    );
  });

  it("names a sync that read nothing, not the empty statistics of a new audit", () => {
    const fresh = seoTestWorkspace();
    fresh.metricsStatus = "unavailable";
    expect(seoAuditGaps(fresh).map((gap) => gap.message)).not.toContain(
      "statisticsUnavailable",
    );
    const empty = seoTestWorkspace();
    empty.metrics = [{ ...seoTestMetric(), coverage: "unavailable" }];
    empty.metricsStatus = "partial";
    expect(seoAuditGaps(empty)).toContainEqual({
      message: "statisticsUnavailable",
      fix: "sync",
    });
  });

  it("claims no missing source where a filter narrows the statistics", () => {
    for (const filters of [
      { channel: "all" },
      { pageId: "page" },
      { scopeId: "scope" },
      { searchType: "discover" },
    ]) {
      const narrowed = seoViewNarrowed(filters);
      expect(narrowed).toBe(true);
      const workspace = seoTestWorkspace();
      expect(
        seoAuditGaps(workspace, narrowed).map((gap) => gap.message),
      ).toEqual(["noCheck"]);
    }
    expect(
      seoViewNarrowed({ channel: null, pageId: null, scopeId: null }),
    ).toBe(false);
    expect(seoViewNarrowed({ searchType: "web" })).toBe(false);
  });

  it("offers no fix the reader cannot take", () => {
    const workspace = seoTestWorkspace();
    workspace.availableActions = {
      ...workspace.availableActions,
      canSyncMetrics: false,
      canRequestAnalysis: false,
    };
    expect(seoAuditGaps(workspace).map((gap) => gap.fix)).toEqual([
      null,
      null,
      null,
    ]);
  });

  it("skips routine notes and the cut-rows note, and names every other note Core writes", () => {
    const workspace = seoTestWorkspace();
    workspace.metrics = [
      {
        ...seoTestMetric(),
        notes: [
          SEO_STATISTICS_SEARCH_CONSOLE_FINAL_DATA_NOTE,
          SEO_STATISTICS_QUERY_ROWS_ANONYMIZED_NOTE,
          seoStatisticsQueryRowsCutNote(500),
          seoStatisticsKeywordRowsCutNote(25000),
          seoStatisticsKeywordsLeftOutNote(["kw (US)", "kw (DE)"], 25, 3),
        ],
      },
      {
        ...seoTestMetric(),
        id: "ga4:sessions",
        key: "sessions",
        source: "ga4",
        propertyId: "properties/1",
        channel: "organic",
        notes: [
          SEO_STATISTICS_QUERY_FAILED_NOTE,
          SEO_STATISTICS_ANALYTICS_TIME_ZONE_NOTE,
          SEO_STATISTICS_ANALYTICS_NO_AGGREGATE_NOTE,
          SEO_STATISTICS_ANALYTICS_THRESHOLDING_NOTE,
          SEO_STATISTICS_ANALYTICS_TRUNCATED_NOTE,
        ],
      },
    ];
    expect(seoAuditGaps(workspace).filter((gap) => gap.fix === "sync")).toEqual(
      [
        { message: "keywordRowsCut", count: 25000, fix: "sync" },
        {
          message: "keywordsLeftOut",
          count: 2,
          names: ["kw (US)", "kw (DE)"],
          fix: "sync",
        },
        { message: "queryFailed", fix: "sync" },
        { message: "analyticsTimeZone", fix: "sync" },
        { message: "analyticsNoAggregate", fix: "sync" },
        { message: "analyticsThresholding", fix: "sync" },
        { message: "analyticsTruncated", fix: "sync" },
      ],
    );
  });

  it("reads the notes of the latest sync, the cut rows and the newest check only", () => {
    const workspace = seoTestWorkspace();
    workspace.metrics = [
      {
        ...seoTestMetric(),
        notes: [SEO_STATISTICS_QUERY_ROWS_UNAVAILABLE_NOTE, "A new note."],
      },
      // An older sync of the same source: its note is no longer news.
      {
        ...seoTestMetric(),
        id: "old:clicks",
        observedAt: new Date("2025-12-01T00:00:00Z"),
        notes: ["An old note."],
      },
    ];
    workspace.searchQueries = {
      observationId: "sync",
      propertyId: "sc-domain:example.com",
      from: "2026-01-01",
      to: "2026-01-02",
      timeZone: "UTC",
      observedAt: new Date("2026-01-03T00:00:00Z"),
      rowLimit: 500,
      truncated: true,
      rows: [],
    };
    const check = seoTestObservation(workspace);
    workspace.observations = [
      // A sync has no tests and is not the newest check.
      {
        ...check,
        id: "sync",
        coverage: { checked: 0, skipped: 0, failed: 0 },
      },
      {
        ...check,
        coverage: {
          checked: 10,
          skipped: 2,
          failed: 1,
          modules: {
            notRequested: 1,
            failed: 1,
            notRequestedNames: ["links.refresh"],
            failedNames: ["keyword.refresh"],
          },
        },
      },
      {
        ...check,
        id: "older",
        coverage: { checked: 1, skipped: 9, failed: 9 },
      },
    ];
    workspace.availableActions.canUsePaidSearchData = false;
    workspace.history = { limit: 200, limited: true, evidenceLimited: true };
    expect(seoAuditGaps(workspace)).toEqual([
      { message: "noAnalytics", fix: "connect_ga4" },
      { message: "queryRows", fix: "sync" },
      { message: "note", note: "A new note.", fix: "sync" },
      { message: "queriesTruncated", count: 500, fix: null },
      { message: "notChecked", count: 2, fix: "run_check" },
      { message: "failed", count: 1, fix: "run_check" },
      {
        message: "modulesNotRequested",
        names: ["links.refresh"],
        fix: "run_check",
      },
      {
        message: "modulesFailed",
        names: ["keyword.refresh"],
        fix: "run_check",
      },
      { message: "paidOff", fix: null },
      { message: "historyLimited", count: 200, fix: null },
    ]);
  });
});
