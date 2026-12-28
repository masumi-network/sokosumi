import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { describe, expect, it } from "vitest";
import {
  SEO_QUERY_RETRY_MS,
  SEO_SEARCH_STALE_MS,
  type SeoAgentStep,
  seoActionHeadline,
  seoAgentBrief,
  seoFixCheckState,
} from "./seo-agent-model";
import { seoTestStrategy, seoTestWorkspace } from "./seo-test-fixture";

const synced = new Date("2026-11-07T12:00:00Z");
function searchMetric(
  key: string,
  value: number,
): ProjectSeoWorkspace["metrics"][number] {
  return {
    id: `metric:${key}`,
    key,
    label: key,
    unit: "count",
    source: "search_console",
    propertyId: "sc-domain:example.com",
    value,
    from: "2026-10-09",
    to: "2026-11-05",
    timeZone: "America/Los_Angeles",
    channel: "organic",
    observedAt: synced,
    coverage: "partial",
    points: [],
    notes: [],
  };
}
function opportunity(id: string): ProjectSeoWorkspace["actions"][number] {
  return {
    id,
    kind: "opportunity",
    evidence: ["Query: battery"],
    observationId: "962a86bb-5702-4d64-a6c4-15be5bf8ed80",
    pageUrl: "https://example.com/",
    findingIds: [],
    title: id,
    why: "heuristic",
    effort: "low",
    expectedEffect: "hypothesis",
    edit: null,
    taskId: null,
    status: "recommended",
  };
}
function connected() {
  const workspace = seoTestWorkspace();
  workspace.availableActions.canSyncMetrics = true;
  workspace.metrics = [
    searchMetric("clicks", 2),
    searchMetric("impressions", 28),
  ];
  return workspace;
}

describe("SEO agent brief", () => {
  it("offers the audit's strategy actions by destination after the fixes and before upkeep", () => {
    const workspace = connected();
    workspace.actions = [opportunity("first")];
    expect(
      seoAgentBrief(workspace, synced).steps.some(
        (step) => step.kind === "strategy",
      ),
    ).toBe(false);
    workspace.strategy = seoTestStrategy();
    const steps = seoAgentBrief(workspace, synced).steps;
    expect(steps.map((step) => step.kind).slice(0, 4)).toEqual([
      "action",
      "strategy",
      "strategy",
      "refresh",
    ]);
    // One row per place: the page action and the two pages of the listing action.
    expect(steps[1]).toEqual({ kind: "strategy", count: 2, places: true });
    expect(steps[2]).toEqual({ kind: "strategy", count: 1, places: false });
  });

  it("loads missing query rows after a retry delay, not right after a sync", () => {
    const brief = seoAgentBrief(connected(), synced);
    expect(brief.steps).toContainEqual({
      kind: "refresh",
      reason: "no_queries",
    });
    // A sync that just ran without query rows is not retried at once.
    expect(brief.autoRefresh).toBe(false);
    expect(
      seoAgentBrief(
        connected(),
        new Date(synced.getTime() + SEO_QUERY_RETRY_MS + 1),
      ).autoRefresh,
    ).toBe(true);
  });

  it("refreshes stale Search Console data automatically, but only when it may sync", () => {
    const later = new Date(synced.getTime() + SEO_SEARCH_STALE_MS + 1);
    expect(seoAgentBrief(connected(), later).autoRefresh).toBe(true);
    const readOnly = connected();
    readOnly.availableActions.canSyncMetrics = false;
    expect(seoAgentBrief(readOnly, later).autoRefresh).toBe(false);
    const withQueries = connected();
    withQueries.searchQueries = {
      observationId: crypto.randomUUID(),
      propertyId: "sc-domain:example.com",
      from: "2026-10-01",
      to: "2026-10-28",
      timeZone: "UTC",
      observedAt: synced,
      rowLimit: 250,
      truncated: false,
      rows: [],
    };
    expect(
      seoAgentBrief(
        withQueries,
        new Date(synced.getTime() + SEO_SEARCH_STALE_MS),
      ).autoRefresh,
    ).toBe(false);
  });

  it("puts confirmed fixes before review opportunities and lists every one", () => {
    const workspace = connected();
    workspace.actions = [
      opportunity("o1"),
      opportunity("o2"),
      { ...opportunity("f1"), kind: "fix", evidence: [] },
      opportunity("o3"),
    ];
    const brief = seoAgentBrief(workspace, synced);
    expect(
      brief.steps.flatMap((step) =>
        step.kind === "action" ? [step.action.id] : [],
      ),
    ).toEqual(["f1", "o1", "o2", "o3"]);
    expect(brief).toMatchObject({ fixes: 1, opportunities: 3 });
  });

  it("recommends no dismissed action", () => {
    const workspace = connected();
    workspace.actions = [
      opportunity("o1"),
      { ...opportunity("f1"), kind: "fix", evidence: [] },
      { ...opportunity("o2"), dismissed: true },
    ];
    const brief = seoAgentBrief(workspace, synced);
    expect(
      brief.steps.flatMap((step) =>
        step.kind === "action" ? [step.action.id] : [],
      ),
    ).toEqual(["f1", "o1"]);
    expect(brief).toMatchObject({ fixes: 1, opportunities: 1 });
  });

  it("offers connection and research steps instead of empty numbers", () => {
    const workspace = seoTestWorkspace();
    workspace.availableActions.canSyncMetrics = true;
    workspace.availableActions.canUsePaidSearchData = false;
    const brief = seoAgentBrief(workspace, synced);
    expect(brief.steps).toEqual(
      expect.arrayContaining([
        { kind: "connect", provider: "search_console" },
        { kind: "competitors", available: false },
      ]),
    );
    // One Google step at a time: Search Console comes first.
    expect(brief.steps).not.toContainEqual({
      kind: "connect",
      provider: "ga4",
    });
  });

  it("drops the add-competitor step once a competitor is saved without paid data", () => {
    const workspace = seoTestWorkspace();
    workspace.availableActions.canUsePaidSearchData = false;
    workspace.competitors = [
      {
        id: "saved",
        url: "https://competitor.example/",
        role: "competitor",
        confirmed: true,
        source: "saved",
        rank: null,
        backlinks: null,
        referringDomains: null,
        observedAt: null,
        observationId: null,
        version: 1,
        canConfirm: true,
        exclusionReason: null,
      },
    ];
    const kinds = seoAgentBrief(workspace, synced).steps.map(
      (step) => step.kind,
    );
    expect(kinds).not.toContain("competitors");
    workspace.availableActions.canUsePaidSearchData = true;
    expect(
      seoAgentBrief(workspace, synced).steps.map((step) => step.kind),
    ).toContain("competitors");
  });

  it("offers no competitor step where a saved competitor can show nothing", () => {
    const workspace = seoTestWorkspace();
    Object.assign(workspace.availableActions, {
      canUsePaidSearchData: false,
      canRequestAnalysis: false,
    });
    const kinds = () =>
      seoAgentBrief(workspace, synced).steps.map((step) => step.kind);
    expect(kinds()).not.toContain("competitors");
    // A check can still use a saved competitor, so the step returns with checks.
    workspace.availableActions.canRequestAnalysis = true;
    expect(kinds()).toContain("competitors");
    // A tracked site that the audit rejected as not_product does NOT satisfy the competitor nudge.
    workspace.productCompetitors = [
      {
        id: "tracked-blog",
        name: "Review Blog",
        host: "blog.example",
        websiteUrl: "https://blog.example/",
        pricingUrl: null,
        source: "both",
        priceModel: "free",
        priceQuote: null,
        estimatedMonthlyVisits: 5000,
        keywordCount: 100,
        trackedCompetitorId: "tracked-blog",
        auditStatus: "not_product",
      },
    ];
    expect(kinds()).toContain("competitors");
    // A verified or tracked product competitor satisfies the non-paid competitor nudge too.
    workspace.productCompetitors = [
      {
        id: "audit:getjuicy.app",
        name: "Juicy",
        host: "getjuicy.app",
        websiteUrl: "https://getjuicy.app/",
        pricingUrl: null,
        source: "audit",
        priceModel: "freemium",
        priceQuote: null,
        estimatedMonthlyVisits: 500,
        keywordCount: 40,
        trackedCompetitorId: null,
        auditStatus: "product",
      },
    ];
    expect(kinds()).not.toContain("competitors");
  });
});

it("puts a cited cross-page experiment ahead of routine cleanup in the agent brief", () => {
  const workspace = connected();
  const experiment = {
    ...opportunity("link-journey"),
    decision: {
      kind: "open_strategy_opportunity" as const,
      alternative: "Visitors may already use the menu.",
      nextCheck: "Compare clicks to the booking page.",
    },
  };
  const cleanup = { ...opportunity("cleanup"), kind: "fix" as const };
  workspace.actions = [cleanup, experiment];
  const steps = seoAgentBrief(workspace, synced).steps;
  expect(steps[0]).toEqual({ kind: "action", action: experiment });
});

it("uses a measured organic outcome to choose between comparable actions only for the verified host", () => {
  const workspace = connected();
  const a = opportunity("first"),
    b = { ...opportunity("second"), pageUrl: "https://example.com/book" };
  workspace.actions = [a, b];
  workspace.landingPages = {
    verifiedHost: "example.com",
    channel: "organic",
    observationId: b.observationId,
    observedAt: synced,
    propertyId: "properties/1",
    from: "2026-10-01",
    to: "2026-10-31",
    rows: [{ pageUrl: b.pageUrl, sessions: 10, keyEvents: 2 }],
    pageUrls: [b.pageUrl],
  };
  expect(seoAgentBrief(workspace, synced).steps[0]).toEqual({
    kind: "action",
    action: b,
  });
  workspace.landingPages.verifiedHost = "other.example";
  expect(seoAgentBrief(workspace, synced).steps[0]).toEqual({
    kind: "action",
    action: a,
  });
});

describe("seoActionHeadline", () => {
  type Action = ProjectSeoWorkspace["actions"][number];
  const action = (id: string, kind = "fix") => ({ id, kind }) as Action;
  const steps: SeoAgentStep[] = [
    { kind: "action", action: action("a") },
    { kind: "strategy", count: 2, places: false },
    { kind: "action", action: action("b") },
    { kind: "action", action: action("c") },
  ];

  it("counts the fix rows of the list, not its other steps, split by impact worst first", () => {
    const severity = { a: "minor", b: "major", c: "major" } as const;
    expect(
      seoActionHeadline(steps, (row) => severity[row.id as "a" | "b" | "c"]),
    ).toEqual({
      fixes: 3,
      parts: [
        { severity: "major", count: 2 },
        { severity: "minor", count: 1 },
      ],
      suggestions: 0,
    });
  });

  it("names no split when a fix has no issue, so the split never adds up to less than the count", () => {
    expect(
      seoActionHeadline(steps, (row) => (row.id === "a" ? null : "major")),
    ).toEqual({ fixes: 3, parts: [], suggestions: 0 });
  });

  it("counts suggestions apart from fixes, so a suggestion with no issue keeps the split of the fixes", () => {
    const ideas: SeoAgentStep[] = ["d", "e"].map((id) => ({
      kind: "action",
      action: action(id, "opportunity"),
    }));
    expect(
      seoActionHeadline([...ideas, ...steps], (row) =>
        row.kind === "opportunity" ? null : "major",
      ),
    ).toEqual({
      fixes: 3,
      parts: [{ severity: "major", count: 3 }],
      suggestions: 2,
    });
    // No fix row: nothing to call a thing to fix.
    expect(seoActionHeadline(ideas, () => null)).toEqual({
      fixes: 0,
      parts: [],
      suggestions: 2,
    });
  });
});

describe("seoFixCheckState", () => {
  type Workspace = Parameters<typeof seoFixCheckState>[1];
  const newest = {
    id: "newest",
    kind: "page_check",
    observedAt: new Date("2026-11-21T09:00:00Z"),
  };
  const older = {
    id: "older",
    kind: "audit_full",
    observedAt: new Date("2026-11-03T09:00:00Z"),
  };
  const failedAt = new Date("2026-11-12T09:00:00Z");
  const workspace = { observations: [newest, older] } as unknown as Workspace;
  const fix = (
    observationId: string,
    lastCheckResult?: "failing" | "fixed",
    kind: "fix" | "opportunity" = "fix",
  ) =>
    ({
      observationId,
      lastCheckResult,
      ...(lastCheckResult && { lastCheckAt: failedAt }),
      kind,
    }) as Parameters<typeof seoFixCheckState>[0];

  it("names a fix of an earlier check as failing in the check that found it, or not tested again", () => {
    expect(seoFixCheckState(fix("older", "failing"), workspace)).toEqual({
      state: "failing",
      day: failedAt,
    });
    expect(seoFixCheckState(fix("older"), workspace)).toEqual({
      state: "notTested",
      day: older.observedAt,
    });
  });

  it("says nothing for a fix of the newest check, a suggestion, or a fix a later check fixed", () => {
    expect(seoFixCheckState(fix("newest", "failing"), workspace)).toBeNull();
    expect(
      seoFixCheckState(fix("older", undefined, "opportunity"), workspace),
    ).toBeNull();
    // A fix a later check fixed that still carries a Task stays in its place without a claim.
    expect(seoFixCheckState(fix("older", "fixed"), workspace)).toBeNull();
  });
});
