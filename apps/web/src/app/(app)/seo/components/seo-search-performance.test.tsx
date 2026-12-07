import type {
  ProjectSeoMetric,
  ProjectSeoWorkspace,
} from "@sokosumi/core-client";
import { fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import { createFormats } from "@/i18n/time-format";
import { SeoResultMessagesProvider } from "@/i18n/use-seo-result-translations";
import messages from "../../../../../messages/en.json";
import { SeoSearchPerformance } from "./seo-search-performance";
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
    value: values.reduce((sum, [, val]) => sum + val, 0),
    points: values.map(([date, value]) => ({ date, value })),
  };
}

function makeWorkspace(
  metrics: ProjectSeoMetric[],
  withKeywords = true,
): ProjectSeoWorkspace {
  const workspace = seoTestWorkspace();
  workspace.metricsStatus = "available";
  workspace.metrics = metrics;
  workspace.auditSearchConsole = [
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
  ];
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
  withKeywords = true,
) {
  const data = makeWorkspace(metrics, withKeywords);
  const model = {
    data,
    filters: {
      tab: "agent",
      pageId: null,
      scopeId: null,
      from: null,
      to: null,
    },
    setFilters: vi.fn(async () => {}),
    setKeywordSearch: vi.fn(),
  } as unknown as SeoWorkspaceModel;
  return render(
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
          planDiff={null}
        />
      </SeoResultMessagesProvider>
    </NextIntlClientProvider>,
  );
}

describe("SeoSearchPerformance KPI metric switching", () => {
  it("switches the plotted trend metric when clicking a synced KPI tile and keeps unsynced tiles static", () => {
    renderSearchPerformance([
      metricSeries("clicks", "count", [
        ["2026-11-30", 1],
        ["2026-12-01", 2],
      ]),
      metricSeries("impressions", "count", [
        ["2026-11-30", 42],
        ["2026-12-01", 65],
      ]),
    ]);

    expect(
      screen.getByText(messages.App.Seo.agent.selectMetricHint),
    ).toBeVisible();

    const clicksTile = screen.getByTestId("seo-kpi-tile-clicks");
    const impressionsTile = screen.getByTestId("seo-kpi-tile-impressions");
    const ctrTile = screen.getByTestId("seo-kpi-tile-ctr");
    const positionTile = screen.getByTestId("seo-kpi-tile-averagePosition");

    expect(clicksTile.tagName).toBe("BUTTON");
    expect(impressionsTile.tagName).toBe("BUTTON");
    expect(ctrTile.tagName).toBe("DIV");
    expect(positionTile.tagName).toBe("DIV");
    expect(clicksTile).toHaveAttribute("aria-pressed", "true");
    expect(impressionsTile).toHaveAttribute("aria-pressed", "false");
    expect(
      screen.getByRole("group", { name: "Search clicks" }),
    ).toBeInTheDocument();

    fireEvent.click(impressionsTile);
    expect(impressionsTile).toHaveAttribute("aria-pressed", "true");
    expect(clicksTile).toHaveAttribute("aria-pressed", "false");
    expect(
      screen.getByRole("group", { name: "Search impressions" }),
    ).toBeInTheDocument();

    // Top chart stays focused on Search Console metrics (Keyword searches lives below in Strategy brief).
    expect(
      screen.queryByRole("radio", { name: "Keyword searches" }),
    ).toBeNull();

    fireEvent.click(clicksTile);
    expect(clicksTile).toHaveAttribute("aria-pressed", "true");
    expect(
      screen.getByRole("group", { name: "Search clicks" }),
    ).toBeInTheDocument();
  });

  it("hides the metric-switch hint and keeps the lone active KPI tile static yet highlighted when only one series is synced", () => {
    const first = renderSearchPerformance([
      metricSeries("clicks", "count", [
        ["2026-11-30", 1],
        ["2026-12-01", 2],
      ]),
    ]);
    expect(
      screen.queryByText(messages.App.Seo.agent.selectMetricHint),
    ).toBeNull();
    const clicksTile = screen.getByTestId("seo-kpi-tile-clicks");
    expect(clicksTile.tagName).toBe("DIV");
    expect(clicksTile).toHaveAttribute("data-active", "true");
    expect(clicksTile).toHaveClass("bg-background");
    expect(clicksTile.querySelector(".text-foreground")).not.toBeNull();
    first.unmount();

    // When zero daily series are synced, all 4 KPI totals remain readable instead of dimmed,
    // and the keyword demand chart renders as fallback when keyword demand rows exist.
    renderSearchPerformance([], true);
    for (const key of ["clicks", "impressions", "ctr", "averagePosition"]) {
      const tile = screen.getByTestId(`seo-kpi-tile-${key}`);
      expect(tile.tagName).toBe("DIV");
      expect(tile).toHaveClass("bg-background");
      expect(tile.querySelector(".text-foreground")).not.toBeNull();
    }
    expect(
      screen.getByRole("button", { name: /ai agent marketplace/i }),
    ).toBeInTheDocument();
  });

  it("plots and switches non-clicks Search Console series even when clicks is unsynced (with or without keywords)", () => {
    const series = [
      metricSeries("impressions", "count", [
        ["2026-11-30", 42],
        ["2026-12-01", 65],
      ]),
      metricSeries("ctr", "ratio", [
        ["2026-11-30", 0.02],
        ["2026-12-01", 0.04],
      ]),
    ];

    const first = renderSearchPerformance(series, true);
    expect(
      screen.getByRole("group", { name: "Search impressions" }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("seo-kpi-tile-ctr"));
    expect(
      screen.getByRole("group", { name: "Click-through rate" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("radio", { name: "Keyword searches" }),
    ).toBeNull();
    fireEvent.click(screen.getByTestId("seo-kpi-tile-impressions"));
    expect(
      screen.getByRole("group", { name: "Search impressions" }),
    ).toBeInTheDocument();
    first.unmount();

    // Without keyword demand rows, it plots the synced impressions trend directly instead of an empty demand chart.
    renderSearchPerformance(series, false);
    expect(
      screen.getByRole("group", { name: "Search impressions" }),
    ).toBeInTheDocument();
  });

  it("maps Core's daily position metric to the Average position KPI tab so all 4 tabs switch cleanly", () => {
    renderSearchPerformance([
      metricSeries("clicks", "count", [
        ["2026-11-30", 1],
        ["2026-12-01", 2],
      ]),
      metricSeries("impressions", "count", [
        ["2026-11-30", 42],
        ["2026-12-01", 65],
      ]),
      metricSeries("ctr", "ratio", [
        ["2026-11-30", 0.02],
        ["2026-12-01", 0.04],
      ]),
      metricSeries("position", "position", [
        ["2026-11-30", 9.4],
        ["2026-12-01", 8.2],
      ]),
    ]);

    const positionTile = screen.getByTestId("seo-kpi-tile-averagePosition");
    expect(positionTile.tagName).toBe("BUTTON");
    fireEvent.click(positionTile);
    expect(positionTile).toHaveAttribute("aria-pressed", "true");
    expect(
      screen.getByRole("group", { name: "Average position" }),
    ).toBeInTheDocument();
  });

  it("shows explicit timeframes for both KPI totals and daily series, and filters low-volume CTR spikes by default with an opt-in toggle", () => {
    renderSearchPerformance([
      metricSeries("clicks", "count", [
        ["2026-10-13", 1],
        ["2026-11-23", 1],
        ["2026-12-04", 3],
      ]),
      metricSeries("impressions", "count", [
        ["2026-10-13", 1],
        ["2026-11-23", 28],
        ["2026-12-04", 94],
      ]),
      metricSeries("ctr", "ratio", [
        ["2026-10-13", 1.0],
        ["2026-11-23", 0.036],
        ["2026-12-04", 0.032],
      ]),
    ]);

    // Explicit timeframe pills on both the KPI strip and daily chart.
    expect(screen.getByTestId("seo-kpi-period-pill")).toHaveTextContent(
      /90 days/,
    );
    expect(screen.getByTestId("seo-chart-period-label")).toHaveTextContent(
      /Daily trend.*53 days/,
    );

    // Switch to CTR: the 1-impression 100% spike day is hidden by default so 3.6%/3.2% stay readable.
    fireEvent.click(screen.getByTestId("seo-kpi-tile-ctr"));
    expect(screen.queryByText("100%")).toBeNull();
    expect(
      screen.getByText("Hidden — low volume (1 / 1 impr.)"),
    ).toBeInTheDocument();
    expect(screen.getByTestId("seo-ctr-low-volume-note")).toHaveTextContent(
      /1 low-volume day \(<10 impressions\) hidden/,
    );

    // Toggling "Show all days" reveals the 100% day and its low-volume ratio context.
    const toggle = screen.getByTestId("seo-ctr-low-volume-toggle");
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(
      screen.getByText("100% (1 / 1 impr. · low volume)"),
    ).toBeInTheDocument();
    expect(screen.getByTestId("seo-ctr-low-volume-note")).toHaveTextContent(
      /Showing all days, including 1 low-volume day/,
    );
  });

  it("warns instead of hiding CTR days when fewer than 2 normal-volume days exist, and leaves zero-impression days plain Not available", () => {
    const base = [
      metricSeries("clicks", "count", [
        ["2026-10-12", 0],
        ["2026-10-13", 1],
        ["2026-10-14", 0],
      ]),
      metricSeries("impressions", "count", [
        ["2026-10-12", 0],
        ["2026-10-13", 1],
        ["2026-10-14", 4],
      ]),
      {
        ...metricSeries("ctr", "ratio", [
          ["2026-10-12", 0],
          ["2026-10-13", 1.0],
          ["2026-10-14", 0],
        ]),
        points: [
          { date: "2026-10-12", value: null },
          { date: "2026-10-13", value: 1.0 },
          { date: "2026-10-14", value: 0 },
        ],
      },
    ];
    renderSearchPerformance(base);
    fireEvent.click(screen.getByTestId("seo-kpi-tile-ctr"));

    expect(screen.getByTestId("seo-ctr-low-volume-note")).toHaveTextContent(
      /Low-volume data: daily CTR can jump sharply/,
    );
    expect(screen.queryByTestId("seo-ctr-low-volume-toggle")).toBeNull();
    expect(
      screen.getByText("100% (1 / 1 impr. · low volume)"),
    ).toBeInTheDocument();
    expect(screen.getByText("Not available")).toBeInTheDocument();
  });

  it("keeps all Average position days plotted, shows impression volume per day, explains blended averages, and links to Rankings", () => {
    const data = makeWorkspace([
      metricSeries("impressions", "count", [
        ["2026-10-13", 1],
        ["2026-12-04", 94],
      ]),
      metricSeries("position", "position", [
        ["2026-10-13", 1.0],
        ["2026-12-04", 8.3],
      ]),
    ]);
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
    render(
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
            planDiff={null}
          />
        </SeoResultMessagesProvider>
      </NextIntlClientProvider>,
    );

    fireEvent.click(screen.getByTestId("seo-kpi-tile-averagePosition"));
    expect(screen.getByText("1.0 (1 impr. · low volume)")).toBeInTheDocument();
    expect(screen.getByText("8.3 (94 impr.)")).toBeInTheDocument();
    expect(
      screen.getByText(/Average spot across every search.*#1–#10 is page 1/i),
    ).toBeVisible();

    fireEvent.click(screen.getByTestId("seo-position-open-rankings"));
    expect(setFilters).toHaveBeenCalledWith({
      tab: "rankings",
      rankings: "keywords",
      keywordStatus: "ranked",
    });
  });
});
