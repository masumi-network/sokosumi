import type {
  ProjectSeoSiteSpeed,
  ProjectSeoWorkspace,
} from "@sokosumi/core-client";
import { describe, expect, it } from "vitest";
import {
  seoActionPageFilters,
  seoCrawlActionItems,
  seoMatchesPageFilter,
  seoResearchActionItems,
  seoSiteSpeedIssues,
} from "./seo-actions-queue-model";
import { seoTestObservation, seoTestWorkspace } from "./seo-test-fixture";

function makeSpeedRow(
  url: string,
  lcpMs: number,
): ProjectSeoSiteSpeed["rows"][number] {
  return {
    url,
    audited: true,
    tier: "full",
    devices: [
      {
        pageUrl: url,
        testedUrl: url,
        device: "mobile",
        field: { status: "unavailable" },
        lab: {
          status: "measured",
          runs: 1,
          ok: 1,
          lighthouse: null,
          median: { lcp: lcpMs, cls: 0.01, fcp: null, tbt: null, si: null },
        },
      },
    ],
  };
}

describe("seo-actions-queue-model", () => {
  it("detects Site speed issues only when a page fails or needs improvement", () => {
    const allFast: ProjectSeoSiteSpeed = {
      observationId: "obs-1",
      observedAt: new Date("2026-12-06T10:00:00Z"),
      dropped: 0,
      rows: [
        makeSpeedRow("https://example.com/", 1650),
        makeSpeedRow("https://example.com/features", 2100),
      ],
    };
    expect(seoSiteSpeedIssues(allFast)).toEqual({
      hasIssues: false,
      issueCount: 0,
      passingCount: 2,
      totalMeasured: 2,
    });

    const withSlow: ProjectSeoSiteSpeed = {
      ...allFast,
      rows: [
        makeSpeedRow("https://example.com/", 1650),
        makeSpeedRow("https://example.com/slow", 4300),
      ],
    };
    expect(seoSiteSpeedIssues(withSlow)).toEqual({
      hasIssues: true,
      issueCount: 1,
      passingCount: 1,
      totalMeasured: 2,
    });
  });

  it("extracts found crawl issues for the unified action queue", () => {
    const workspace = seoTestWorkspace();
    workspace.observations = [
      {
        ...seoTestObservation(workspace),
        id: "obs-full",
        kind: "audit_full",
        siteCrawl: {
          state: "crawled",
          snapshotId: "snap-1",
          read: 10,
          stop: "complete",
          gaps: [],
          javascript: {
            unseen: 0,
            groups: [
              { group: "/app/*", state: "needs javascript", shellPages: 2 },
            ],
          },
          pageChecks: {
            noindexInSitemap: {
              total: 1,
              urls: ["https://example.com/walkthrough"],
              notDetermined: 0,
            },
            badCanonicals: { total: 0, pages: [], notDetermined: 0 },
            missingTitle: { total: 0, urls: [], notDetermined: 0 },
            missingH1: { total: 0, urls: [], notDetermined: 0 },
            duplicateTitles: { total: 0, groups: [], notDetermined: 0 },
          },
        } as unknown as ProjectSeoWorkspace["observations"][number]["siteCrawl"],
      },
    ];

    const items = seoCrawlActionItems(workspace);
    expect(items).toHaveLength(2);
    expect(items.find((item) => item.check === "javascript")).toMatchObject({
      urls: [],
      sampleLabels: ["/app/*"],
    });
    expect(
      items.find((item) => item.check === "noindexInSitemap"),
    ).toMatchObject({
      check: "noindexInSitemap",
      severity: "major",
      total: 1,
      target: "crawl",
      urls: ["https://example.com/walkthrough"],
    });
  });

  it("extracts actionable Search Console discovery actions from research", () => {
    const workspace = seoTestWorkspace();
    const items = seoResearchActionItems(workspace, {
      checkedAt: new Date("2026-12-06T10:00:00Z"),
      actions: [
        {
          url: "https://example.com/features",
          action: "Submit updated sitemap",
          evidence: "1 URL is missing from sitemap",
        },
      ],
      changes: [],
    } as unknown as NonNullable<
      ProjectSeoWorkspace["auditSearchConsole"]
    >[number]["discovery"]);

    expect(items).toEqual([
      {
        id: "research:search_console_actions",
        kind: "search_console_actions",
        count: 1,
        title: "Submit updated sitemap",
        urls: ["https://example.com/features"],
        target: "indexing",
      },
    ]);
  });

  it("builds per-page filter options sorted by item count and matches normalized URLs", () => {
    const workspace = seoTestWorkspace();
    workspace.pages = [
      {
        ...workspace.pages[0],
        id: "p-home",
        url: "https://example.com/",
        label: "",
      },
      {
        ...workspace.pages[0],
        id: "p-feat",
        url: "https://example.com/features",
        label: "",
      },
      {
        ...workspace.pages[0],
        id: "p-clean",
        url: "https://example.com/clean",
        label: "",
      },
    ];

    const filters = seoActionPageFilters(
      workspace,
      [
        ["https://example.com/features"],
        ["https://example.com/features/"],
        ["https://example.com/"],
      ],
      "Home page",
    );

    expect(filters).toEqual([
      {
        id: "p-feat",
        url: "https://example.com/features",
        label: "/features",
        count: 2,
      },
      {
        id: "p-home",
        url: "https://example.com/",
        label: "Home page",
        count: 1,
      },
    ]);
    expect(
      seoMatchesPageFilter(
        ["https://example.com/features/"],
        "https://example.com/features",
      ),
    ).toBe(true);
    expect(
      seoMatchesPageFilter(
        ["https://example.com/"],
        "https://example.com/features",
      ),
    ).toBe(false);
  });
});
