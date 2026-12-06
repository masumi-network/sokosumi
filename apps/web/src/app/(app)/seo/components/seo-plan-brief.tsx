"use client";

import {
  Activity,
  BarChart3,
  Link2,
  type LucideIcon,
  MousePointerClick,
  ScanSearch,
  TrendingUp,
  Users,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useId } from "react";
import { cn } from "@/lib/utils";
import type { SeoPlanMessageModel } from "./seo-plan-message-model";

type InsightSource = SeoPlanMessageModel["insights"][number]["source"];

const DEFAULT_SOURCE_STYLE: {
  icon: LucideIcon;
  iconClass: string;
  surfaceClass: string;
} = {
  icon: Activity,
  iconClass: "text-muted-foreground",
  surfaceClass: "bg-senary",
};

const SOURCE_STYLE: Record<
  InsightSource,
  { icon: LucideIcon; iconClass: string; surfaceClass: string }
> = {
  search_console: {
    icon: MousePointerClick,
    iconClass: "text-status-info",
    surfaceClass: "bg-chart-5-quinary",
  },
  analytics: {
    icon: BarChart3,
    iconClass: "text-status-success",
    surfaceClass: "bg-senary",
  },
  crawl: {
    icon: ScanSearch,
    iconClass: "text-status-warning",
    surfaceClass: "bg-chart-2-quinary",
  },
  keywords: {
    icon: TrendingUp,
    iconClass: "text-status-warning",
    surfaceClass: "bg-chart-4-quinary",
  },
  competitors: {
    icon: Users,
    iconClass: "text-status-info",
    surfaceClass: "bg-chart-1-quinary",
  },
  backlinks: {
    icon: Link2,
    iconClass: "text-status-success",
    surfaceClass: "bg-chart-3-quinary",
  },
};

/**
 * The strongest audit signals behind the plan, arranged as a wide scannable list
 * with source-specific icons and subtle semantic tints. Nothing renders when empty.
 */
export function SeoPlanInsights({
  insights,
}: Pick<SeoPlanMessageModel, "insights">) {
  const ui = useTranslations("App.Seo");
  const headingId = useId();
  if (!insights.length) return null;
  return (
    <section
      className="border-border space-y-4 border-t pt-7"
      aria-labelledby={headingId}
    >
      <div className="space-y-1">
        <h4
          id={headingId}
          className="text-foreground flex items-center gap-2 text-sm font-semibold tracking-tight"
        >
          <Activity
            aria-hidden
            className="text-status-warning size-4 shrink-0"
          />
          <span>{ui("planMessage.insights")}</span>
        </h4>
        <p className="text-muted-foreground text-xs leading-relaxed">
          {ui("planMessage.insightsIntro", { count: insights.length })}
        </p>
      </div>
      <ul
        role="list"
        aria-label={ui("planMessage.insights")}
        className="space-y-3"
      >
        {insights.map((insight) => {
          const style = Object.hasOwn(SOURCE_STYLE, insight.source)
            ? SOURCE_STYLE[insight.source]
            : DEFAULT_SOURCE_STYLE;
          const SourceIcon = style.icon;
          return (
            <li
              key={insight.fact}
              className={cn(
                "border-border min-w-0 space-y-2 rounded-xl border px-4 py-3.5 sm:px-5 sm:py-4",
                style.surfaceClass,
              )}
            >
              <p className="text-muted-foreground flex items-center gap-1.5 text-xs font-medium">
                <SourceIcon
                  aria-hidden
                  className={cn("size-3.5 shrink-0", style.iconClass)}
                />
                <span>{ui(`planMessage.sources.${insight.source}`)}</span>
              </p>
              <p
                lang="en"
                className="text-foreground max-w-prose text-sm leading-relaxed break-words"
              >
                {insight.fact}
              </p>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
