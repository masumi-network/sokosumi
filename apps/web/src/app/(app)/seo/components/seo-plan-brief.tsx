"use client";

import { useTranslations } from "next-intl";
import { useId } from "react";
import type { SeoPlanMessageModel } from "./seo-plan-message-model";

/**
 * The strongest audit signals behind the plan, each shown as a quiet scannable card with its data source.
 * Nothing renders for a plan without recorded signals.
 */
export function SeoPlanInsights({
  insights,
}: Pick<SeoPlanMessageModel, "insights">) {
  const ui = useTranslations("App.Seo");
  const headingId = useId();
  if (!insights.length) return null;
  return (
    <section className="space-y-3" aria-labelledby={headingId}>
      <div className="space-y-0.5">
        <h4
          id={headingId}
          className="text-foreground text-xs font-semibold tracking-wide uppercase"
        >
          {ui("planMessage.insights")}
        </h4>
        <p className="text-muted-foreground text-xs">
          {ui("planMessage.insightsIntro", { count: insights.length })}
        </p>
      </div>
      <ul
        role="list"
        aria-label={ui("planMessage.insights")}
        className="grid gap-3.5 sm:grid-cols-3"
      >
        {insights.map((insight) => (
          <li
            key={insight.fact}
            className="bg-senary border-border flex min-w-0 flex-col justify-between gap-2.5 rounded-xl border p-4"
          >
            <p
              lang="en"
              className="text-foreground text-sm leading-relaxed font-medium break-words"
            >
              {insight.fact}
            </p>
            <p className="text-muted-foreground text-xs font-medium">
              {ui(`planMessage.sources.${insight.source}`)}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}
