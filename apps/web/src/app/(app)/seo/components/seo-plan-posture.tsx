"use client";

import { ArrowRight } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useId } from "react";
import { cn } from "@/lib/utils";
import type { SeoPlanLeverSummary } from "./seo-plan-message-model";
import { seoKeywordDemand } from "./seo-summary-model";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

const TOP_DEMAND_ROWS = 5;

/**
 * Compact top-5 search demand bars displayed beside the Strategy thesis.
 * Uses already-loaded checked keyword volume & rank data from the workspace.
 */
export function SeoPlanDemandSample({ model }: { model: SeoWorkspaceModel }) {
  const ui = useTranslations("App.Seo");
  const format = useFormatter();
  const demand = seoKeywordDemand(model.data, TOP_DEMAND_ROWS);
  if (!demand.rows.length) return null;

  return (
    <div
      data-testid="seo-plan-demand-sample"
      className="bg-senary border-border min-w-0 space-y-2.5 rounded-lg border p-3.5"
    >
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="text-foreground font-semibold">
          {ui("planMessage.demand.title")}
        </span>
        <span className="text-muted-foreground">
          {ui("planMessage.demand.sample")}
        </span>
      </div>
      <ul role="list" className="space-y-2">
        {demand.rows.map((row) => {
          const ratio = Math.max(
            4,
            Math.min(100, Math.round((row.volume / demand.max) * 100)),
          );
          return (
            <li
              key={`${row.keyword}:${row.countryCode}:${row.languageCode}`}
              className="space-y-1 tabular-nums"
            >
              <div className="flex items-baseline justify-between gap-2 text-xs">
                <span
                  lang="en"
                  className="text-foreground min-w-0 truncate font-medium"
                >
                  {row.keyword}
                </span>
                <span className="text-muted-foreground shrink-0 whitespace-nowrap">
                  {ui("planMessage.demand.volumePerMonth", {
                    volume: format.number(row.volume),
                  })}
                  {" · "}
                  {row.best !== null ? `#${row.best}` : "—"}
                </span>
              </div>
              <div className="bg-border h-1.5 overflow-hidden rounded-full">
                <div
                  className="bg-foreground h-full rounded-full"
                  style={{ width: `${ratio}%` }}
                />
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * Strategic posture across all weighed levers: active ("Push now") and held ("Hold").
 * Active levers link straight to Actions; held levers offer a one-click Ask shortcut into the inline chat.
 */
export function SeoPlanPosture({
  levers,
  onOpenActions,
  onAskLever,
}: {
  levers: readonly SeoPlanLeverSummary[];
  onOpenActions: () => void;
  onAskLever?: (lever: SeoPlanLeverSummary) => void;
}) {
  const ui = useTranslations("App.Seo");
  const labelId = useId();
  if (!levers.length) return null;

  return (
    <div data-testid="seo-plan-posture" className="min-w-0">
      <p id={labelId} className="sr-only">
        {ui("planMessage.posture.label")}
      </p>
      <ul
        role="list"
        aria-labelledby={labelId}
        className="border-border divide-border divide-y border-t"
      >
        {levers.map((row) => {
          const active = row.status === "in_plan";
          const leverName = ui(`planMessage.levers.${row.lever}`);
          return (
            <li
              key={row.lever}
              data-lever-status={row.status}
              className="grid grid-cols-1 gap-x-3 gap-y-1.5 py-2.5 text-sm sm:grid-cols-[8.5rem_5rem_minmax(0,1fr)_auto] sm:items-center"
            >
              <div className="flex items-center gap-2 font-semibold">
                <span
                  aria-hidden
                  className={cn(
                    "size-2 shrink-0 rounded-full",
                    active
                      ? "bg-foreground"
                      : "border-muted-foreground border-2",
                  )}
                />
                <span className="text-foreground truncate">{leverName}</span>
              </div>
              <span
                className={cn(
                  "text-xs font-medium",
                  active ? "text-foreground" : "text-muted-foreground",
                )}
              >
                {active
                  ? ui("planMessage.posture.pushNow")
                  : ui("planMessage.posture.hold")}
              </span>
              <p
                lang="en"
                className="text-muted-foreground min-w-0 break-words"
              >
                {row.why}
              </p>
              <div className="flex shrink-0 items-center gap-2 sm:justify-end">
                {active && row.stepCount > 0 ? (
                  <button
                    type="button"
                    onClick={onOpenActions}
                    className="text-foreground hover:text-muted-foreground focus-visible:ring-ring inline-flex items-center gap-1 rounded-sm text-xs font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-2"
                  >
                    {ui("planMessage.posture.firstWaveCount", {
                      count: row.stepCount,
                    })}
                    <ArrowRight aria-hidden className="size-3.5" />
                  </button>
                ) : active ? (
                  <button
                    type="button"
                    onClick={onOpenActions}
                    className="text-foreground hover:text-muted-foreground focus-visible:ring-ring inline-flex items-center gap-1 rounded-sm text-xs font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-2"
                  >
                    {ui("tabs.actions")}
                    <ArrowRight aria-hidden className="size-3.5" />
                  </button>
                ) : (
                  <>
                    <span className="text-muted-foreground text-xs">—</span>
                    {onAskLever ? (
                      <button
                        type="button"
                        onClick={() => onAskLever(row)}
                        aria-label={ui("planMessage.posture.askLeverAria", {
                          lever: leverName,
                        })}
                        className="border-border bg-background text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-ring rounded-md border px-2 py-0.5 text-xs font-medium transition-colors outline-none focus-visible:ring-2"
                      >
                        {ui("planMessage.posture.ask")}
                      </button>
                    ) : null}
                  </>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
