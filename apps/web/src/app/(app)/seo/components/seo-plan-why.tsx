"use client";

import { Activity, ChevronRight } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import type { SeoTab } from "../seo-query";
import type { SeoOtherDestinations } from "./seo-action-counts";
import { SEO_INSIGHT_SOURCE_ICON } from "./seo-plan-brief";
import {
  SEO_PLAN_LEVERS,
  type SeoPlanLeverKey,
  type SeoPlanMessageModel,
} from "./seo-plan-message-model";
import { SeoShowMore } from "./seo-shared";

type InsightSource = SeoPlanMessageModel["insights"][number]["source"];

/** The tab that shows the data behind a signal. A source with no tab of its own links nowhere. */
const SOURCE_TAB: Partial<Record<InsightSource, SeoTab>> = {
  search_console: "traffic",
  analytics: "traffic",
  keywords: "keywords",
  competitors: "competitors",
  crawl: "health",
};

/** The summary leads with the strongest signals: the rest wait behind one click. */
const VISIBLE_SIGNALS = 3;

const LEVER_CLASS =
  "group hover:bg-accent focus-visible:ring-ring -mx-1.5 flex w-[calc(100%+0.75rem)] min-w-0 items-start gap-3 rounded-md px-1.5 py-1 text-left outline-none focus-visible:ring-2";

const LINK_CLASS =
  "text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-ring -my-1 -me-2 inline-flex h-7 max-sm:min-h-11 shrink-0 items-center gap-1 rounded-md ps-2 pe-1.5 text-xs font-medium transition-colors outline-none focus-visible:ring-2";

/**
 * What the executive summary rests on, under the first steps, as one block in view: what the audit found, then
 * every focus area with how many actions it holds and what it covers. Each signal opens the tab with its data, each focus
 * area its actions.
 */
export function SeoPlanWhy({
  message,
  destinations = {},
  actionsByLever,
  onOpenTab,
  onOpenLever,
  part,
}: {
  message: SeoPlanMessageModel;
  /** The rows the Actions tab lists under each focus area: the count here is the count behind the click. */
  destinations?: SeoOtherDestinations;
  actionsByLever: Record<SeoPlanLeverKey, number>;
  onOpenTab: (tab: SeoTab) => void;
  onOpenLever: (lever: SeoPlanLeverKey) => void;
  /** One half only: the chat shows what the audit found under the thesis and the focus areas under the steps. */
  part?: "found" | "focus";
}) {
  const ui = useTranslations("App.Seo");
  const [allSignals, setAllSignals] = useState(false);
  if (!message.levers.length && !message.insights.length) return null;
  if (part === "found" && !message.insights.length) return null;
  // The plan names the focus areas it weighed. The others are listed after them, so every area's actions are one
  // click away.
  const areas = [
    ...message.levers.map((lever) => ({
      why: lever.why,
      key: lever.lever,
      held: lever.status !== "in_plan" || lever.allStepsDismissed,
      planned: lever.steps.length,
    })),
    ...SEO_PLAN_LEVERS.filter(
      (key) => !message.levers.some((lever) => lever.lever === key),
    ).map((key) => ({ key, held: false, planned: 0 })),
  ].filter(
    (area) =>
      destinations[area.key] ||
      actionsByLever[area.key] > 0 ||
      ("why" in area && area.why),
  );
  if (!areas.length && (part === "focus" || !message.insights.length))
    return null;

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
            {(allSignals
              ? message.insights
              : message.insights.slice(0, VISIBLE_SIGNALS)
            ).map((insight) => {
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
          {message.insights.length > VISIBLE_SIGNALS ? (
            <SeoShowMore
              more={ui("planMessage.why.moreSignals", {
                count: message.insights.length - VISIBLE_SIGNALS,
              })}
              expanded={allSignals}
              onToggle={() => setAllSignals((shown) => !shown)}
            />
          ) : null}
        </section>
      ) : null}
      {part === "found" || !areas.length ? null : (
        <section className="space-y-4 pt-4">
          <h4 className="text-foreground text-sm font-medium">
            {ui("planMessage.why.focus")}
          </h4>
          <ul className="divide-border divide-y">
            {areas.map((area) => {
              const count = actionsByLever[area.key];
              const other = !count ? destinations[area.key] : undefined;
              if (!count && !other && "why" in area)
                return (
                  <li
                    key={area.key}
                    className="space-y-1 py-2.5 text-sm first:pt-0 last:pb-0"
                  >
                    <span className="font-medium">
                      {ui(`planMessage.levers.${area.key}`)}
                    </span>
                    <span className="text-muted-foreground ms-2 text-xs">
                      {area.held
                        ? ui("planMessage.focusAreas.onHold")
                        : ui("planMessage.focusAreas.actionCount", { count })}
                    </span>
                    <p lang="en" className="text-muted-foreground text-sm">
                      {area.why}
                    </p>
                  </li>
                );
              // The reason names the area's planned steps, so the count says them apart from the rest.
              const planned = area.held ? 0 : Math.min(area.planned, count);
              const more = count - planned;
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
                      {/* What the area covers, not the plan's own step: the steps above already say that. */}
                      <span className="text-muted-foreground block text-xs leading-relaxed">
                        {ui(`planMessage.leverAbout.${area.key}`)}
                      </span>
                    </span>
                    <span className="text-muted-foreground group-hover:text-foreground mt-0.5 inline-flex shrink-0 items-center gap-0.5 text-xs tabular-nums">
                      {area.held && !other
                        ? `${ui("planMessage.focusAreas.onHold")} · `
                        : null}
                      {other
                        ? ui(
                            other.kind === "promotion"
                              ? "actions.focusFilter.openPromotion"
                              : "actions.dismissed.title",
                            { count: other.count },
                          )
                        : planned > 0 && more > 0
                          ? ui("planMessage.focusAreas.plannedPlusMore", {
                              planned,
                              more,
                            })
                          : ui("planMessage.focusAreas.actionCount", { count })}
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
