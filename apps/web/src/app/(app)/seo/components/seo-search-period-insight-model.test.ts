import type { ProjectSeoMetric } from "@sokosumi/core-client";
import { describe, expect, it } from "vitest";
import { seoSearchPeriodInsight } from "./seo-search-period-insight-model";

const days = Array.from({ length: 14 }, (_, index) =>
  new Date(Date.UTC(2026, 10, 15 + index)).toISOString().slice(0, 10),
);
// Clicks fell from 70 to 49 while impressions grew from 140 to 147 at position 3.
const daily = {
  clicks: (index: number) => (index < 7 ? 10 : 7),
  impressions: (index: number) => (index < 7 ? 20 : 21),
  position: () => 3,
};
const insight = {
  kind: "clicks_fell_position_held" as const,
  previous: { from: "2026-11-15", to: "2026-11-21" },
  current: { from: "2026-11-22", to: "2026-11-28" },
  beforeClicks: 70,
  afterClicks: 49,
  beforeImpressions: 140,
  afterImpressions: 147,
  beforePosition: 3,
  afterPosition: 3,
};
const scope = { from: "2026-11-01", to: "2026-11-30" };

function metrics(
  change: Partial<ProjectSeoMetric> = {},
  points = true,
): ProjectSeoMetric[] {
  return (["clicks", "impressions", "position"] as const).map((key) => ({
    id: `sync-1:${key}`,
    key,
    label: key,
    unit: key === "position" ? "position" : "count",
    source: "search_console",
    propertyId: "sc-domain:shop.example",
    value: 1,
    from: "2026-11-15",
    to: "2026-11-28",
    timeZone: "America/Los_Angeles",
    channel: "organic",
    observedAt: new Date("2026-11-30T08:00:00Z"),
    coverage: "complete",
    points: points
      ? days.map((date, index) => ({ date, value: daily[key](index) }))
      : [],
    notes: [],
    ...change,
  }));
}

describe("seoSearchPeriodInsight", () => {
  it("computes the insight of a sync from before seo-bot derived it", () => {
    expect(seoSearchPeriodInsight("personal", metrics(), scope)).toMatchObject({
      current: insight.current,
      beforeClicks: 70,
      afterClicks: 49,
    });
  });

  it("shows seo-bot's stored insight without the daily points", () => {
    expect(
      seoSearchPeriodInsight(
        "personal",
        metrics({ derivedInsight: insight }, false),
        scope,
      ),
    ).toEqual({
      previous: insight.previous,
      current: insight.current,
      property: "sc-domain:shop.example",
      beforeClicks: 70,
      afterClicks: 49,
      beforeImpressions: 140,
      afterImpressions: 147,
      beforePosition: 3,
      afterPosition: 3,
    });
  });

  it("shows nothing when seo-bot found no insight, even where the old rule holds", () => {
    expect(
      seoSearchPeriodInsight(
        "personal",
        metrics({ derivedInsight: null }),
        scope,
      ),
    ).toBeNull();
  });

  it("keeps the sharing gate and the selected period", () => {
    const derived = metrics({ derivedInsight: insight }, false);
    expect(seoSearchPeriodInsight("organization", derived, scope)).toBeNull();
    expect(
      seoSearchPeriodInsight("personal", derived, {
        from: "2026-11-01",
        to: "2026-11-27",
      }),
    ).toBeNull();
  });
});
