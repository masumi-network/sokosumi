import type {
  ProjectSeoMetric,
  ProjectSeoWorkspace,
} from "@sokosumi/core-client";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { createFormats } from "@/i18n/time-format";
import { SeoResultMessagesProvider } from "@/i18n/use-seo-result-translations";
import messages from "../../../../../messages/en.json";
import {
  SeoSearchPerformance,
  seoSyncedSearchSeries,
} from "./seo-search-performance";
import { seoSearchTraffic } from "./seo-statistics-model";
import {
  SEO_TEST_PAGE,
  seoTestKeyword,
  seoTestWorkspace,
} from "./seo-test-fixture";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

function metricSeries(
  key: ProjectSeoMetric["key"],
  unit: ProjectSeoMetric["unit"],
  values: [string, number][],
  totalOverride?: number,
): ProjectSeoMetric {
  return {
    id: `sync:${key}`,
    key,
    label: "",
    unit,
    source: "search_console",
    propertyId: "sc-domain:sokosumi.com",
    channel: "organic",
    from: values[0][0],
    to: values.at(-1)?.[0] ?? values[0][0],
    timeZone: "UTC",
    observedAt: new Date("2026-12-03T00:00:00Z"),
    coverage: "complete",
    notes: [],
    value: totalOverride ?? values.reduce((sum, [, val]) => sum + val, 0),
    points: values.map(([date, value]) => ({ date, value })),
  };
}

function makeWorkspace(
  metrics: ProjectSeoMetric[],
  options: { withAudit?: boolean; withKeywords?: boolean } = {},
): ProjectSeoWorkspace {
  const { withAudit = true, withKeywords = true } = options;
  const workspace = seoTestWorkspace();
  workspace.metricsStatus = "available";
  workspace.metrics = metrics;
  workspace.auditSearchConsole = withAudit
    ? [
        {
          taskId: "audit-task-1",
          propertyId: "sc-domain:sokosumi.com",
          from: new Date("2026-09-03T00:00:00Z"),
          to: new Date("2026-12-01T00:00:00Z"),
          pageUrls: ["https://sokosumi.com/"],
          measuredPages: [],
          coverage: "complete",
          clicks: 8,
          impressions: 1383,
          ctr: 0.0058,
          averagePosition: 8.8,
          propertyTotals: {
            clicks: 8,
            impressions: 1383,
            ctr: 0.0058,
            averagePosition: 8.8,
          },
          opportunities: [],
          previous: null,
          queries: { rows: [], truncated: false },
        },
      ]
    : [];
  workspace.observations = [
    {
      id: "obs-audit-1",
      kind: "audit_full",
      source: "seo_coworker",
      observedAt: new Date("2026-12-04T12:00:00Z"),
      pageIds: [SEO_TEST_PAGE],
      scopeVersion: 2,
      sourceTaskId: "audit-task-1",
      countryCode: "US",
      languageCode: "en",
      devices: ["mobile", "desktop"],
      rulebookVersion: "v1",
      artifactHash: "hash-1",
      issues: 1,
      coverage: { checked: 10, skipped: 0, failed: 1 },
    } as ProjectSeoWorkspace["observations"][number],
  ];
  workspace.keywords = withKeywords
    ? [
        seoTestKeyword({
          id: "kw-1",
          keyword: "ai agent marketplace",
          volume: 6600,
          position: 7,
          checkedResults: 19,
          observationId: "obs-audit-1",
        }),
        seoTestKeyword({
          id: "kw-2",
          keyword: "hire ai agents",
          volume: 4400,
          position: 12,
          checkedResults: 19,
          observationId: "obs-audit-1",
        }),
      ]
    : [];
  return workspace;
}

function renderSearchPerformance(
  metrics: ProjectSeoMetric[],
  options: {
    withAudit?: boolean;
    withKeywords?: boolean;
    planDiff?: ReactNode;
  } = {},
) {
  const data = makeWorkspace(metrics, options);
  const setFilters = vi.fn(async () => {});
  const model = {
    data,
    filters: {
      tab: "agent",
      pageId: null,
      scopeId: null,
      from: null,
      to: null,
    },
    setFilters,
    setKeywordSearch: vi.fn(),
  } as unknown as SeoWorkspaceModel;
  const view = render(
    <NextIntlClientProvider
      locale="en"
      timeZone="UTC"
      formats={createFormats()}
      messages={messages}
    >
      <SeoResultMessagesProvider messages={messages.App.Seo}>
        <SeoSearchPerformance
          model={model}
          auditReport={data.auditSearchConsole?.[0]}
          traffic={seoSearchTraffic(data.metrics)}
          periodId="period-1"
          planDiff={options.planDiff ?? null}
        />
      </SeoResultMessagesProvider>
    </NextIntlClientProvider>,
  );
  return { ...view, model, setFilters };
}

describe("SeoSearchPerformance compact KPI overview", () => {
  it("renders a compact 4-up KPI summary strip with period pill, keyword chips, and Traffic CTA without duplicating the daily chart", () => {
    const { setFilters } = renderSearchPerformance([
      metricSeries("clicks", "count", [
        ["2026-11-30", 1],
        ["2026-12-01", 2],
      ]),
      metricSeries("impressions", "count", [
        ["2026-11-30", 42],
        ["2026-12-01", 65],
      ]),
    ]);

    const section = screen.getByRole("region", {
      name: messages.App.Seo.agent.searchOverview,
    });
    // The plan's report picker names the audit and its day: the window stays, short, with no audit wording.
    expect(
      within(section).getByTestId("seo-kpi-period-pill"),
    ).toHaveTextContent(/^Last 90 days to Dec 1$/);
    expect(section).not.toHaveTextContent(/audit/i);
    // The audit totals cover the whole site on the audit's days: Traffic reads other days, so it says where they come from.
    expect(
      within(section).getByText(messages.App.Seo.agent.kpiSourceAudit),
    ).toBeVisible();
    expect(within(section).getByTestId("seo-agent-figures")).toBeVisible();

    const clicksTile = screen.getByTestId("seo-kpi-tile-clicks");
    const impressionsTile = screen.getByTestId("seo-kpi-tile-impressions");
    const ctrTile = screen.getByTestId("seo-kpi-tile-ctr");
    const positionTile = screen.getByTestId("seo-kpi-tile-averagePosition");

    expect(clicksTile).toHaveTextContent("Search clicks");
    expect(clicksTile).toHaveTextContent("8");
    expect(impressionsTile).toHaveTextContent("Search impressions");
    expect(impressionsTile).toHaveTextContent("1,383");
    expect(ctrTile).toHaveTextContent("Click-through rate");
    expect(ctrTile).toHaveTextContent("0.6%");
    expect(positionTile).toHaveTextContent("Average position");
    expect(positionTile).toHaveTextContent("8.8");

    // No duplicate daily trend chart or keyword demand chart inside the Agent overview card.
    expect(screen.queryByRole("group", { name: "Search clicks" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: /ai agent marketplace/i }),
    ).toBeNull();

    // The header button is the one way to Traffic trends: the tiles are figures, not five links to one place.
    fireEvent.click(screen.getByTestId("seo-open-traffic"));
    expect(setFilters).toHaveBeenLastCalledWith({ tab: "traffic" });
    for (const tile of [clicksTile, impressionsTile, ctrTile, positionTile]) {
      fireEvent.click(tile);
      expect(within(tile).queryByRole("button")).toBeNull();
    }
    expect(setFilters).toHaveBeenCalledTimes(1);
  });

  it("falls back to synced Search Console measurements and period when no audit property totals exist", () => {
    renderSearchPerformance(
      [
        metricSeries(
          "clicks",
          "count",
          [
            ["2026-11-30", 12],
            ["2026-12-01", 18],
          ],
          30,
        ),
        metricSeries(
          "impressions",
          "count",
          [
            ["2026-11-30", 400],
            ["2026-12-01", 600],
          ],
          1000,
        ),
        metricSeries(
          "position",
          "position",
          [
            ["2026-11-30", 9.4],
            ["2026-12-01", 8.2],
          ],
          8.6,
        ),
      ],
      { withAudit: false },
    );

    expect(screen.getByTestId("seo-kpi-period-pill")).toHaveTextContent(
      /^Last 2 days to Dec 1$/,
    );
    // Synced figures are the pages in view, not the whole site.
    expect(
      screen.getByText(messages.App.Seo.agent.kpiSourcePages),
    ).toBeVisible();
    expect(
      screen.queryByText(messages.App.Seo.agent.kpiSourceAudit),
    ).toBeNull();
    expect(screen.getByTestId("seo-kpi-tile-clicks")).toHaveTextContent("30");
    expect(screen.getByTestId("seo-kpi-tile-impressions")).toHaveTextContent(
      "1,000",
    );
    expect(screen.getByTestId("seo-kpi-tile-ctr")).toHaveTextContent(
      messages.App.Seo.none,
    );
    expect(
      screen.getByTestId("seo-kpi-tile-averagePosition"),
    ).toHaveTextContent("8.6");
  });

  it("omits the KPI strip when neither audit totals nor synced metrics exist, while preserving planDiff", () => {
    renderSearchPerformance([], {
      withAudit: false,
      planDiff: <div data-testid="plan-diff-footer">Compared to prior run</div>,
    });

    expect(screen.queryByTestId("seo-kpi-strip")).toBeNull();
    expect(screen.getByTestId("seo-agent-figures")).toBeVisible();
    expect(screen.getByTestId("plan-diff-footer")).toBeVisible();
  });

  it("keeps seoSyncedSearchSeries mapping Core's daily position series to averagePosition", () => {
    const data = makeWorkspace([
      metricSeries("clicks", "count", [
        ["2026-11-30", 1],
        ["2026-12-01", 2],
      ]),
      metricSeries("position", "position", [
        ["2026-11-30", 9.4],
        ["2026-12-01", 8.2],
      ]),
    ]);
    const series = seoSyncedSearchSeries({ data });
    expect(series.clicks?.key).toBe("clicks");
    expect(series.averagePosition?.key).toBe("position");
    expect(series.impressions).toBeUndefined();
  });
});
