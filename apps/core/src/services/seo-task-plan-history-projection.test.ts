import { describe, expect, it } from "vitest";
import {
  type HistoryVerdictRow,
  projectPreviousSeoPlan,
  projectSeoHistoryVerdict,
  seoHistorySiteKey,
} from "./seo-task-plan-history-projection";

const deliveredAt = new Date("2026-10-04T00:10:00Z");
const siteKey = "example.test";
const pageUrl = "https://www.example.test/page";
const publicPlan = { steps: [{ action: "Fix the title", pageUrl }] };

describe("SEO plan history projection", () => {
  it("uses bare host and non-default port for the site key", () => {
    expect(seoHistorySiteKey("https://WWW.Example.Test:443/path")).toBe(
      siteKey,
    );
    expect(seoHistorySiteKey("http://example.test:80")).toBe(siteKey);
    expect(seoHistorySiteKey("https://example.test:8443")).toBe(
      "example.test:8443",
    );
    expect(seoHistorySiteKey("https://sub.example.test")).toBe(
      "sub.example.test",
    );
    expect(seoHistorySiteKey("broken")).toBeUndefined();
  });

  it("projects only bounded shared strategy fields and same-site page URLs", () => {
    const why = "w".repeat(200);
    const shared = {
      thesis: "t".repeat(300),
      levers: Array.from({ length: 6 }, () => ({
        lever: "content",
        status: "in_plan",
        why,
      })),
      steps: [
        {
          action: "a".repeat(210),
          kind: "content",
          pageUrl: "https://other.test/",
          queries: ["private query"],
          wording: "example wording",
        },
        {
          action: "Check the battery tab",
          pageUrl: `${pageUrl}?tab=battery#section`,
        },
        {
          action: "Measure title performance",
          pageUrl: `${pageUrl}#section`,
        },
      ],
      opaque: "private metadata",
    };
    expect(
      projectPreviousSeoPlan(publicPlan, shared, siteKey, deliveredAt),
    ).toEqual({
      deliveredOn: "2026-10-04",
      source: "search_console",
      thesis: "t".repeat(240),
      levers: Array.from({ length: 5 }, () => ({
        lever: "content",
        status: "in_plan",
        why: why.slice(0, 160),
      })),
      steps: [
        { action: "a".repeat(200), kind: "content" },
        { action: "Check the battery tab" },
        { action: "Measure title performance", pageUrl },
      ],
    });
  });

  it("falls back to the public plan for invalid shared steps and returns null for an unusable audit", () => {
    const invalid = {
      steps: Array.from({ length: 8 }, () => ({ action: "Too many" })),
    };
    expect(
      projectPreviousSeoPlan(publicPlan, invalid, siteKey, deliveredAt),
    ).toEqual({
      deliveredOn: "2026-10-04",
      source: "public",
      steps: publicPlan.steps,
    });
    expect(
      projectPreviousSeoPlan(
        { steps: [{ action: " " }] },
        invalid,
        siteKey,
        deliveredAt,
      ),
    ).toBeNull();
  });
});

const id = "acf0eb15-35e4-498d-ac34-a4a1f5c969e7";
const result = {
  schema: "sokosumi.seo-impact/1",
  impactId: id,
  pageUrl,
  property: "sc-domain:example.test",
  changedAt: "2026-10-04T00:10:00Z",
  changeSource: "audit_recheck",
  observedAt: "2026-12-01",
  windowCrawl: "2026-10-07",
  state: "tested",
  verdict: { verdict: "effect detected", direction: "up" },
  controlled: true,
  comparison: { pageUrl: "https://example.test/private-control" },
  windows: { window: { start: "2026-10-07", end: "2026-10-30" } },
  pageByDate: [{ clicks: 6 }],
  retryAfter: null,
};
const row: HistoryVerdictRow = {
  id,
  pageUrl,
  changeSource: "audit_recheck",
  changedAt: deliveredAt,
  verdictAt: null,
  updatedAt: new Date("2026-12-01"),
  windowStart: null,
  windowEnd: new Date("2026-10-31"),
  state: "measured",
  verdict: result,
  title: "t".repeat(180),
  kind: "k".repeat(70),
  reason: "store-only",
};

describe("SEO impact history projection", () => {
  it("uses worker windows as fallback and leaves out comparison data and raw evidence", () => {
    expect(projectSeoHistoryVerdict(row, siteKey)).toEqual({
      id,
      pageUrl,
      changeSource: "audit_recheck",
      changedOn: "2026-10-04",
      verdictOn: "2026-12-01",
      windowStart: "2026-10-07",
      windowEnd: "2026-10-31",
      outcome: "effect detected",
      direction: "up",
      controlled: true,
      title: "t".repeat(160),
      kind: "k".repeat(64),
    });
  });

  it("drops verdicts for another site or a different stored change", () => {
    expect(projectSeoHistoryVerdict(row, "elsewhere.test")).toBeUndefined();
    expect(
      projectSeoHistoryVerdict(
        { ...row, verdict: { ...result, changeSource: "cuso_done" } },
        siteKey,
      ),
    ).toBeUndefined();
  });

  it("drops a measured verdict for a query-bearing page", () => {
    const queryPage = `${pageUrl}?tab=battery`;
    expect(
      projectSeoHistoryVerdict(
        {
          ...row,
          pageUrl: queryPage,
          verdict: { ...result, pageUrl: queryPage },
        },
        siteKey,
      ),
    ).toBeUndefined();
  });

  it("reports closed unmeasurable rows and clears stale worker fields", () => {
    expect(
      projectSeoHistoryVerdict(
        { ...row, state: "not_measurable", reason: "r".repeat(180) },
        siteKey,
      ),
    ).toMatchObject({
      outcome: "not measurable",
      direction: null,
      controlled: false,
      windowStart: null,
      reason: "r".repeat(160),
    });
  });

  it("omits direction and uses the stored reason when the change was not confirmed", () => {
    expect(
      projectSeoHistoryVerdict(
        {
          ...row,
          verdict: { ...result, state: "change not confirmed", verdict: null },
        },
        siteKey,
      ),
    ).toMatchObject({
      outcome: "change not confirmed",
      direction: null,
      reason: "store-only",
    });
  });
});
