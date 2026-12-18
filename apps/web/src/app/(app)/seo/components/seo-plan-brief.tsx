"use client";

import {
  Activity,
  ArrowRight,
  BarChart3,
  Link2,
  type LucideIcon,
  MousePointerClick,
  ScanSearch,
  TrendingUp,
  Users,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode, useId } from "react";
import type {
  SeoPlanLeverSummary,
  SeoPlanMessageModel,
} from "./seo-plan-message-model";

type InsightSource = SeoPlanMessageModel["insights"][number]["source"];
type LeverKey = SeoPlanLeverSummary["lever"];

export const SEO_INSIGHT_SOURCE_ICON: Record<InsightSource, LucideIcon> = {
  search_console: MousePointerClick,
  analytics: BarChart3,
  crawl: ScanSearch,
  keywords: TrendingUp,
  competitors: Users,
  backlinks: Link2,
};

/** Ordered strategic levers each audit evidence source primarily informs. */
const SOURCE_TO_LEVERS: Record<InsightSource, readonly LeverKey[]> = {
  crawl: ["foundations", "internal_links"],
  keywords: ["content", "internal_links"],
  competitors: ["content", "authority"],
  backlinks: ["authority", "internal_links"],
  search_console: ["content", "foundations", "measurement"],
  analytics: ["measurement", "foundations"],
};

/**
 * Maps an audit signal source to its primary active strategic focus lever, if any.
 */
function resolveSignalLever(
  source: InsightSource,
  levers: readonly SeoPlanLeverSummary[],
): LeverKey | null {
  const activeKeys = new Set(
    levers
      .filter((lever) => lever.status === "in_plan" && !lever.allStepsDismissed)
      .map((lever) => lever.lever),
  );
  if (!activeKeys.size) return null;
  const candidates = Object.hasOwn(SOURCE_TO_LEVERS, source)
    ? SOURCE_TO_LEVERS[source]
    : [];
  return candidates.find((key) => activeKeys.has(key)) ?? null;
}

/**
 * The strongest audit signals behind the plan, each linked to the strategic focus area it informs.
 * Nothing renders when empty.
 */
export function SeoPlanInsights({
  insights,
  levers = [],
  onSelectLever,
  demand,
}: Pick<SeoPlanMessageModel, "insights"> & {
  levers?: readonly SeoPlanLeverSummary[];
  onSelectLever?: (lever: LeverKey) => void;
  /** The search demand behind the plan: the last signal, and the only one when the audit names none. */
  demand?: ReactNode;
}) {
  const ui = useTranslations("App.Seo");
  const headingId = useId();
  if (!insights.length && !demand) return null;

  return (
    <section
      className="border-border space-y-4 border-t pt-7"
      aria-labelledby={headingId}
    >
      <h4
        id={headingId}
        className="text-foreground flex items-center gap-2 text-sm font-semibold tracking-tight"
      >
        <Activity
          aria-hidden
          className="text-muted-foreground size-4 shrink-0"
        />
        <span>{ui("planMessage.insights")}</span>
      </h4>
      <ul
        role="list"
        aria-label={ui("planMessage.insights")}
        className="divide-border divide-y"
      >
        {insights.map((insight) => {
          const SourceIcon = Object.hasOwn(
            SEO_INSIGHT_SOURCE_ICON,
            insight.source,
          )
            ? SEO_INSIGHT_SOURCE_ICON[insight.source]
            : Activity;
          const lever = resolveSignalLever(insight.source, levers);
          const leverLabel = lever
            ? ui("planMessage.signalFocusLink", {
                lever: ui(`planMessage.levers.${lever}`),
              })
            : null;
          return (
            <li
              key={insight.fact}
              className="min-w-0 space-y-2 py-3.5 first:pt-0 last:pb-0"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-muted-foreground flex items-center gap-1.5 text-xs font-medium">
                  <SourceIcon aria-hidden className="size-3.5 shrink-0" />
                  <span>{ui(`planMessage.sources.${insight.source}`)}</span>
                </p>
                {lever && leverLabel ? (
                  onSelectLever ? (
                    <button
                      type="button"
                      onClick={() => onSelectLever(lever)}
                      className="text-muted-foreground hover:text-foreground focus-visible:ring-ring hit-area inline-flex items-center gap-1 rounded-sm text-xs font-medium underline-offset-4 transition-colors outline-none hover:underline focus-visible:ring-2"
                    >
                      <span>{leverLabel}</span>
                      <ArrowRight aria-hidden className="size-3 shrink-0" />
                    </button>
                  ) : (
                    <span className="text-muted-foreground text-xs font-medium">
                      {leverLabel}
                    </span>
                  )
                ) : null}
              </div>
              <p
                lang="en"
                className="text-foreground max-w-prose text-sm leading-relaxed break-words"
              >
                {insight.fact}
              </p>
              {insight.implication ? (
                <p
                  lang="en"
                  className="text-muted-foreground max-w-prose text-xs leading-relaxed break-words"
                >
                  {insight.implication}
                </p>
              ) : null}
            </li>
          );
        })}
        {demand ? (
          <li className="min-w-0 py-3.5 first:pt-0 last:pb-0">{demand}</li>
        ) : null}
      </ul>
    </section>
  );
}
