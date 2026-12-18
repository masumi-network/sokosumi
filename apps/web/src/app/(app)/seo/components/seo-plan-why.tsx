"use client";

import { Activity, ChevronDown, ChevronRight } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";
import type { SeoTab } from "../seo-query";
import { SEO_INSIGHT_SOURCE_ICON } from "./seo-plan-brief";
import type {
  SeoPlanLeverKey,
  SeoPlanMessageModel,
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

const LINK_CLASS =
  "text-muted-foreground hover:text-foreground focus-visible:ring-ring hit-area inline-flex shrink-0 items-center gap-0.5 rounded-sm text-xs font-medium underline-offset-4 transition-colors outline-none hover:underline focus-visible:ring-2";

/**
 * What the executive summary rests on: the audit signals behind the plan and the reason for each focus area. On the
 * Agent tab it is part of the strategy text and always in view; the narrow chat sheet folds it. Each signal opens
 * the tab with its data, each focus area its actions.
 */
export function SeoPlanWhy({
  message,
  fold = false,
  onOpenTab,
  onOpenLever,
}: {
  message: SeoPlanMessageModel;
  /** The narrow chat sheet folds the block, closed; the Agent tab shows it under the strategy text. */
  fold?: boolean;
  onOpenTab: (tab: SeoTab) => void;
  onOpenLever: (lever: SeoPlanLeverKey) => void;
}) {
  const ui = useTranslations("App.Seo");
  const [open, setOpen] = useState(!fold);
  const activeLevers = message.levers.filter(
    (lever) => lever.status === "in_plan" && !lever.allStepsDismissed,
  );
  if (!message.levers.length && !message.insights.length) return null;

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <div
        data-testid="seo-plan-why"
        className={cn("min-w-0", !fold && "border-border border-t pt-5")}
      >
        {fold ? (
          <CollapsibleTrigger asChild>
            <button
              type="button"
              className="hover:bg-accent focus-visible:ring-ring -mx-2 flex w-[calc(100%+1rem)] items-center gap-2 rounded-lg px-2 py-2 text-left text-sm transition-colors outline-none focus-visible:ring-2 max-sm:min-h-11"
            >
              <span className="text-foreground font-medium">
                {ui("planMessage.why.title")}
              </span>
              <span className="text-muted-foreground ms-auto min-w-0 truncate text-xs tabular-nums">
                {ui("planMessage.focusAreas.summary", {
                  areas: activeLevers.length,
                  signals: message.insights.length,
                })}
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
        ) : null}
        <CollapsibleContent
          className={cn(fold ? "space-y-5 pt-3 pb-1" : "space-y-6")}
        >
          {message.insights.length > 0 ? (
            <section className="space-y-2">
              <h4 className="text-muted-foreground text-xs font-medium">
                {ui("planMessage.why.found")}
              </h4>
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
            </section>
          ) : null}
          {message.levers.length > 0 ? (
            <section className="space-y-2">
              <h4 className="text-muted-foreground text-xs font-medium">
                {ui("planMessage.why.focus")}
              </h4>
              <ul className="divide-border divide-y">
                {message.levers.map((lever) => {
                  const held =
                    lever.status !== "in_plan" || lever.allStepsDismissed;
                  return (
                    <li
                      key={lever.lever}
                      className="py-2.5 first:pt-0 last:pb-0"
                    >
                      <button
                        type="button"
                        onClick={() => onOpenLever(lever.lever)}
                        className="group hover:bg-accent focus-visible:ring-ring -mx-1.5 flex w-[calc(100%+0.75rem)] min-w-0 items-start gap-3 rounded-md px-1.5 py-1 text-left outline-none focus-visible:ring-2"
                      >
                        <span className="min-w-0 flex-1 space-y-0.5">
                          <span className="text-foreground block text-sm font-medium">
                            {ui(`planMessage.levers.${lever.lever}`)}
                          </span>
                          {lever.why ? (
                            <span
                              lang="en"
                              className={cn(
                                "text-muted-foreground text-xs leading-relaxed",
                                fold ? "line-clamp-1" : "block",
                              )}
                            >
                              {lever.why}
                            </span>
                          ) : null}
                        </span>
                        <span className="text-muted-foreground mt-0.5 inline-flex shrink-0 items-center gap-0.5 text-xs tabular-nums group-hover:text-foreground">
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
              </ul>
            </section>
          ) : null}
        </CollapsibleContent>
      </div>
    </Collapsible>
  );
}
