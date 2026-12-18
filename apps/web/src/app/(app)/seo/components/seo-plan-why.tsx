"use client";

import { Activity, ChevronRight } from "lucide-react";
import { useTranslations } from "next-intl";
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
  "text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-ring -my-1 -me-2 inline-flex h-7 shrink-0 items-center gap-1 rounded-md ps-2 pe-1.5 text-xs font-medium transition-colors outline-none focus-visible:ring-2";

/**
 * What the executive summary rests on, under the first steps, as one block in view: what the audit found, then
 * every focus area with how many actions it holds and why. Each signal opens the tab with its data, each focus
 * area its actions.
 */
export function SeoPlanWhy({
  message,
  actionsByLever,
  onOpenTab,
  onOpenLever,
  part,
}: {
  message: SeoPlanMessageModel;
  /** The rows the Actions tab lists under each focus area: the count here is the count behind the click. */
  actionsByLever: Record<SeoPlanLeverKey, number>;
  onOpenTab: (tab: SeoTab) => void;
  onOpenLever: (lever: SeoPlanLeverKey) => void;
  /** One half only: the chat shows what the audit found under the thesis and the focus areas under the steps. */
  part?: "found" | "focus";
}) {
  const ui = useTranslations("App.Seo");
  if (!message.levers.length && !message.insights.length) return null;
  if (part === "found" && !message.insights.length) return null;
  // The plan names the focus areas it weighed. The others are listed after them, so every area's actions are one
  // click away.
  const areas = [
    ...message.levers.map((lever) => ({
      key: lever.lever,
      why: lever.why,
      held: lever.status !== "in_plan" || lever.allStepsDismissed,
    })),
    ...SEO_PLAN_LEVERS.filter(
      (key) => !message.levers.some((lever) => lever.lever === key),
    ).map((key) => ({ key, why: "", held: false })),
  ];

  return (
    <div
      data-testid={part === "found" ? "seo-plan-found" : "seo-plan-why"}
      className="min-w-0 space-y-5"
    >
      {part !== "focus" && message.insights.length > 0 ? (
        <section className="space-y-2">
          <h4 className="text-foreground text-sm font-medium">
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
      {part === "found" ? null : (
        <section className="space-y-2">
          <h4 className="text-foreground text-sm font-medium">
            {ui("planMessage.why.focus")}
          </h4>
          <ul className="divide-border divide-y">
            {areas.map((area) => {
              const count = actionsByLever[area.key];
              return (
                <li key={area.key} className="py-2.5 first:pt-0 last:pb-0">
                  <button
                    type="button"
                    onClick={() => onOpenLever(area.key)}
                    className={LEVER_CLASS}
                  >
                    <span className="min-w-0 flex-1 space-y-0.5">
                      <span className="text-foreground block text-sm font-medium">
                        {ui(`planMessage.levers.${area.key}`)}
                      </span>
                      {area.why ? (
                        <span
                          lang="en"
                          className="text-muted-foreground block text-xs leading-relaxed"
                        >
                          {area.why}
                        </span>
                      ) : null}
                    </span>
                    <span className="text-muted-foreground group-hover:text-foreground mt-0.5 inline-flex shrink-0 items-center gap-0.5 text-xs tabular-nums">
                      {area.held
                        ? `${ui("planMessage.focusAreas.onHold")} · `
                        : null}
                      {ui("planMessage.focusAreas.actionCount", { count })}
                      <ChevronRight aria-hidden className="size-3" />
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}
