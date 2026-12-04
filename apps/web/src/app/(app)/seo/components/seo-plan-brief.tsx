"use client";

import { useTranslations } from "next-intl";
import type { SeoPlanMessageModel } from "./seo-plan-message-model";

/**
 * The facts the plan stands on, side by side, each with the data it comes from. The fact is the worker's own
 * English text with its number; nothing shows for a plan without facts.
 */
export function SeoPlanInsights({
  insights,
}: Pick<SeoPlanMessageModel, "insights">) {
  const ui = useTranslations("App.Seo");
  if (!insights.length) return null;
  return (
    <ul
      role="list"
      aria-label={ui("planMessage.insights")}
      className="grid gap-3 pt-1 sm:grid-cols-3"
    >
      {insights.map((insight) => (
        <li
          key={insight.fact}
          className="border-control-border min-w-0 space-y-0.5 border-s-2 ps-3"
        >
          <p
            lang="en"
            className="text-foreground text-sm leading-snug font-medium break-words"
          >
            {insight.fact}
          </p>
          <p className="text-muted-foreground text-xs">
            {ui(`planMessage.sources.${insight.source}`)}
          </p>
        </li>
      ))}
    </ul>
  );
}
