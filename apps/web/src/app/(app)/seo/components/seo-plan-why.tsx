"use client";

import { Activity, ChevronDown, ChevronRight } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode, useState } from "react";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";
import type { SeoTab } from "../seo-query";
import { SEO_INSIGHT_SOURCE_ICON } from "./seo-plan-brief";
import {
  SEO_PLAN_LEVERS,
  type SeoPlanLeverKey,
  type SeoPlanMessageModel,
} from "./seo-plan-message-model";

type InsightSource = SeoPlanMessageModel["insights"][number]["source"];

/** The tab that shows the data behind a signal. A source with no tab of its own links nowhere. */
const SOURCE_TAB: Partial<Record<InsightSource, SeoTab>> = {
  search_console: "traffic",
  analytics: "traffic",
  keywords: "keywords",
  competitors: "competitors",
  crawl: "health",
};

const LEVER_CLASS =
  "group hover:bg-accent focus-visible:ring-ring -mx-1.5 flex w-[calc(100%+0.75rem)] min-w-0 items-start gap-3 rounded-md px-1.5 py-1 text-left outline-none focus-visible:ring-2";

const LINK_CLASS =
  "text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-ring -me-1.5 inline-flex shrink-0 items-center gap-0.5 rounded-md px-1.5 py-0.5 text-xs font-medium transition-colors outline-none focus-visible:ring-2";

/** One closed part of the block: its name, how many rows it holds, and the rows once opened. */
function WhyPart({
  title,
  count,
  children,
}: {
  title: string;
  count: number;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger asChild>
        <button
          type="button"
          className="hover:bg-accent focus-visible:ring-ring -mx-2 flex w-[calc(100%+1rem)] items-center gap-2 rounded-lg px-2 py-2 text-left text-sm transition-colors outline-none focus-visible:ring-2 max-sm:min-h-11"
        >
          <span className="text-foreground min-w-0 truncate font-medium">
            {title}
          </span>
          <span className="text-muted-foreground ms-auto shrink-0 text-xs tabular-nums">
            {count}
          </span>
          <ChevronDown
            aria-hidden
            className={cn(
              "text-muted-foreground size-4 shrink-0 transition-transform duration-200 motion-reduce:transition-none",
              open && "rotate-180",
            )}
          />
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent className="pt-2 pb-3">{children}</CollapsibleContent>
    </Collapsible>
  );
}

/**
 * What the executive summary rests on, under the first steps: the audit signals behind the plan and every focus
 * area with its actions. Both parts start closed, so the steps stay the first thing to read. Each signal opens the
 * tab with its data, each focus area its actions.
 */
export function SeoPlanWhy({
  message,
  onOpenTab,
  onOpenLever,
}: {
  message: SeoPlanMessageModel;
  onOpenTab: (tab: SeoTab) => void;
  onOpenLever: (lever: SeoPlanLeverKey) => void;
}) {
  const ui = useTranslations("App.Seo");
  if (!message.levers.length && !message.insights.length) return null;
  // The plan names the focus areas it weighed. The others are listed after them, so every area's actions are one
  // click away.
  const unnamedLevers = SEO_PLAN_LEVERS.filter(
    (key) => !message.levers.some((lever) => lever.lever === key),
  );

  return (
    <div data-testid="seo-plan-why" className="min-w-0">
      {message.insights.length > 0 ? (
        <WhyPart
          title={ui("planMessage.why.found")}
          count={message.insights.length}
        >
          <ul className="divide-border divide-y">
            {message.insights.map((insight) => {
              const SourceIcon = Object.hasOwn(
                SEO_INSIGHT_SOURCE_ICON,
                insight.source,
              )
                ? SEO_INSIGHT_SOURCE_ICON[insight.source]
                : Activity;
              const tab = Object.hasOwn(SOURCE_TAB, insight.source)
                ? SOURCE_TAB[insight.source]
                : undefined;
              return (
                <li
                  key={insight.fact}
                  className="flex min-w-0 items-start gap-2.5 py-2.5 first:pt-0 last:pb-0"
                >
                  <SourceIcon
                    aria-hidden
                    className="text-muted-foreground mt-0.5 size-3.5 shrink-0"
                  />
                  <p className="min-w-0 flex-1 text-sm leading-snug break-words">
                    <span className="sr-only">
                      {`${ui(`planMessage.sources.${insight.source}`)}: `}
                    </span>
                    <span lang="en">{insight.fact}</span>
                    {insight.implication ? (
                      <span
                        lang="en"
                        className="text-muted-foreground mt-0.5 block text-xs leading-relaxed"
                      >
                        {insight.implication}
                      </span>
                    ) : null}
                  </p>
                  {tab ? (
                    <button
                      type="button"
                      className={LINK_CLASS}
                      onClick={() => onOpenTab(tab)}
                    >
                      {ui(`tabs.${tab}`)}
                      <ChevronRight aria-hidden className="size-3" />
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </WhyPart>
      ) : null}
      <WhyPart
        title={ui("planMessage.why.focus")}
        count={message.levers.length + unnamedLevers.length}
      >
        <ul className="divide-border divide-y">
          {message.levers.map((lever) => {
            const held = lever.status !== "in_plan" || lever.allStepsDismissed;
            return (
              <li key={lever.lever} className="py-2.5 first:pt-0 last:pb-0">
                <button
                  type="button"
                  onClick={() => onOpenLever(lever.lever)}
                  className={LEVER_CLASS}
                >
                  <span className="min-w-0 flex-1 space-y-0.5">
                    <span className="text-foreground block text-sm font-medium">
                      {ui(`planMessage.levers.${lever.lever}`)}
                    </span>
                    {lever.why ? (
                      <span
                        lang="en"
                        className="text-muted-foreground block text-xs leading-relaxed"
                      >
                        {lever.why}
                      </span>
                    ) : null}
                  </span>
                  <span className="text-muted-foreground group-hover:text-foreground mt-0.5 inline-flex shrink-0 items-center gap-0.5 text-xs tabular-nums">
                    {held
                      ? ui("planMessage.focusAreas.onHold")
                      : ui("planMessage.posture.stepCount", {
                          count: lever.stepCount,
                        })}
                    <ChevronRight aria-hidden className="size-3" />
                  </span>
                </button>
              </li>
            );
          })}
          {unnamedLevers.map((key) => (
            <li key={key} className="py-2.5 first:pt-0 last:pb-0">
              <button
                type="button"
                onClick={() => onOpenLever(key)}
                className={LEVER_CLASS}
              >
                <span className="text-foreground min-w-0 flex-1 text-sm font-medium">
                  {ui(`planMessage.levers.${key}`)}
                </span>
                <span className="text-muted-foreground group-hover:text-foreground mt-0.5 inline-flex shrink-0 items-center gap-0.5 text-xs">
                  {ui("planMessage.focusAreas.notInPlan")}
                  <ChevronRight aria-hidden className="size-3" />
                </span>
              </button>
            </li>
          ))}
        </ul>
      </WhyPart>
    </div>
  );
}
