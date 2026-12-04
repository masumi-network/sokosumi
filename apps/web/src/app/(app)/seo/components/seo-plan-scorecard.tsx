"use client";

import { useFormatter, useTranslations } from "next-intl";
import { cn } from "@/lib/utils";
import type { SeoTab } from "../seo-query";
import type { SeoPlanMessageModel } from "./seo-plan-message-model";
import type { seoSearchTraffic } from "./seo-statistics-model";
import { seoSummary } from "./seo-summary-model";
import type { useSelectedSeoPlan } from "./use-selected-seo-plan";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

interface ScorecardCell {
  key: string;
  value: string;
  detail: string;
  onClick?: () => void;
}

const GRID_COLUMNS: Record<number, string> = {
  1: "grid-cols-1",
  2: "grid-cols-1 sm:grid-cols-2",
  3: "grid-cols-1 sm:grid-cols-3",
  4: "grid-cols-2 sm:grid-cols-4",
};

/**
 * Top audit-at-a-glance scorecard strip for the unified Strategy card.
 * Renders only cells backed by real workspace measurements (no synthetic zeros).
 */
export function SeoPlanScorecard({
  model,
  report,
  message,
  traffic,
  propertyTotals,
}: {
  model: SeoWorkspaceModel;
  report: ReturnType<typeof useSelectedSeoPlan>["report"];
  message: SeoPlanMessageModel;
  traffic: ReturnType<typeof seoSearchTraffic>;
  propertyTotals?: {
    clicks: number | null;
    impressions: number | null;
  } | null;
}) {
  const ui = useTranslations("App.Seo");
  const format = useFormatter();
  const numbers = seoSummary(model.data);
  const openTab = (tab: SeoTab) => () => {
    if (tab === "rankings") model.setKeywordSearch("");
    if (tab === "actions") {
      model.showActions();
      return;
    }
    void model.setFilters({ tab });
  };

  const cells: ScorecardCell[] = [];

  if (numbers.searches) {
    cells.push({
      key: "demand",
      value: ui("planMessage.scorecard.demandValue", {
        total: format.number(numbers.searches.total),
      }),
      detail: ui("planMessage.scorecard.demandDetail", {
        count: numbers.searches.keywords,
      }),
      onClick: openTab("rankings"),
    });
  }

  if (numbers.keywords) {
    const clicks = propertyTotals?.clicks ?? traffic?.clicks;
    const impressions = propertyTotals?.impressions ?? traffic?.impressions;
    const rankingParts = [ui("planMessage.scorecard.ranking")];
    if (clicks != null && impressions != null) {
      rankingParts.push(
        ui("planMessage.scorecard.clicksImpressions", {
          clicks: format.number(clicks),
          impressions: format.number(impressions),
        }),
      );
    }
    cells.push({
      key: "rankings",
      value: ui("planMessage.scorecard.rankingValue", {
        found: format.number(numbers.keywords.found),
        read: format.number(numbers.keywords.read),
      }),
      detail: rankingParts.join(" · "),
      onClick: openTab("rankings"),
    });
  }

  const pageCount = report?.pageIds.length || model.data.scope.pageIds.length;
  const checkCount = report
    ? report.coverage.checked + report.coverage.skipped + report.coverage.failed
    : (numbers.tests?.total ?? 0);
  const competitorCount = model.data.competitors.length;
  if (pageCount > 0 && (checkCount > 0 || competitorCount > 0)) {
    const coverageParts: string[] = [];
    if (checkCount > 0) {
      coverageParts.push(
        ui("planMessage.scorecard.checks", { count: checkCount }),
      );
    }
    if (competitorCount > 0) {
      coverageParts.push(
        ui("planMessage.scorecard.competitors", { count: competitorCount }),
      );
    }
    cells.push({
      key: "coverage",
      value: ui("planMessage.scorecard.pages", { count: pageCount }),
      detail: coverageParts.join(" · "),
    });
  }

  const firstWaveCount = message.steps.length;
  const moreCount = message.remaining.length;
  const totalFound = firstWaveCount + moreCount;
  if (totalFound > 0) {
    const foundDetail =
      moreCount > 0
        ? ui("planMessage.scorecard.foundSplit", {
            firstWave: firstWaveCount,
            more: moreCount,
          })
        : ui("planMessage.scorecard.foundFirstWave", {
            firstWave: firstWaveCount,
          });
    cells.push({
      key: "findings",
      value: ui("planMessage.scorecard.foundValue", { count: totalFound }),
      detail: foundDetail,
      onClick: openTab("actions"),
    });
  }

  if (!cells.length) return null;

  return (
    <div
      data-testid="seo-plan-scorecard"
      className={cn(
        "bg-senary border-border divide-border grid border-b max-sm:divide-y sm:divide-x",
        GRID_COLUMNS[cells.length] ?? GRID_COLUMNS[4],
      )}
    >
      {cells.map((cell) => {
        const inner = (
          <>
            <span className="text-foreground block text-sm font-semibold tabular-nums sm:text-base">
              {cell.value}
            </span>
            <span className="text-muted-foreground block text-xs tabular-nums">
              {cell.detail}
            </span>
          </>
        );
        return cell.onClick ? (
          <button
            key={cell.key}
            type="button"
            onClick={cell.onClick}
            className="hover:bg-accent focus-visible:ring-ring min-w-0 px-4 py-3 text-start transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset"
          >
            {inner}
          </button>
        ) : (
          <div key={cell.key} className="min-w-0 px-4 py-3">
            {inner}
          </div>
        );
      })}
    </div>
  );
}
