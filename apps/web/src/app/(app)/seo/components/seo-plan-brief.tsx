"use client";

import { useTranslations } from "next-intl";
import { useId } from "react";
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

/** One quiet line under the steps: the levers the worker left out of this plan, and why. */
export function SeoPlanLeftOut({
  leftOut,
}: Pick<SeoPlanMessageModel, "leftOut">) {
  const ui = useTranslations("App.Seo");
  const title = useId();
  if (!leftOut.length) return null;
  return (
    <div
      data-testid="seo-plan-left-out"
      className="border-border text-muted-foreground space-y-1 border-b py-3 text-xs"
    >
      <p id={title} className="text-foreground font-medium">
        {ui("planMessage.notInPlan")}
      </p>
      <ul role="list" aria-labelledby={title} className="space-y-1">
        {leftOut.map((row) => (
          <li key={row.lever} className="break-words">
            <span className="text-foreground">
              {ui(`planMessage.levers.${row.lever}`)}
            </span>
            {" · "}
            <span lang="en">{row.why}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
