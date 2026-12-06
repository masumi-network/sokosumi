"use client";

import type { ProjectSeoAction } from "@sokosumi/core-client";
import {
  ArrowRight,
  ChevronDown,
  ChevronRight,
  MessageSquare,
} from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { SeoPlanLeverSummary } from "./seo-plan-message-model";
import { seoPageName } from "./seo-shared";
import { seoKeywordDemand } from "./seo-summary-model";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

const TOP_DEMAND_ROWS = 5;

/**
 * Full-width top-5 search demand bars displayed below Key signals inside the Strategy brief,
 * with a site-specific summary line of total search volume and current rankings.
 */
export function SeoPlanDemandSample({ model }: { model: SeoWorkspaceModel }) {
  const ui = useTranslations("App.Seo");
  const format = useFormatter();
  const demand = seoKeywordDemand(model.data, TOP_DEMAND_ROWS);
  if (!demand.rows.length) return null;

  const totalVolume = demand.rows.reduce((sum, row) => sum + row.volume, 0);
  const rankedCount = demand.rows.filter((row) => row.best !== null).length;

  return (
    <div
      data-testid="seo-plan-demand-sample"
      className="bg-senary border-border min-w-0 space-y-3 rounded-xl border p-4"
    >
      <div className="space-y-1">
        <div className="flex items-baseline justify-between gap-2 text-xs">
          <span className="text-foreground font-semibold">
            {ui("planMessage.demand.title")}
          </span>
          <span className="text-muted-foreground">
            {ui("planMessage.demand.sample")}
          </span>
        </div>
        <p className="text-muted-foreground text-xs leading-relaxed tabular-nums">
          {rankedCount > 0
            ? ui("planMessage.demand.contextRanked", {
                volume: format.number(totalVolume),
                count: demand.rows.length,
                ranked: rankedCount,
              })
            : ui("planMessage.demand.contextUnranked", {
                volume: format.number(totalVolume),
                count: demand.rows.length,
              })}
        </p>
      </div>
      <ul role="list" className="space-y-2.5">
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
 * Clickable strategic focus areas: each row expands inline to reveal the full reasoning,
 * concrete priority steps under that pillar, and direct actions (Open in Actions or Ask).
 */
export function SeoPlanPosture({
  levers,
  siteUrl,
  onOpenActions,
  onInspectAction,
  onAskLever,
}: {
  levers: readonly SeoPlanLeverSummary[];
  siteUrl?: string | null;
  onOpenActions: () => void;
  onInspectAction?: (action: ProjectSeoAction, trigger: HTMLElement) => void;
  onAskLever?: (lever: SeoPlanLeverSummary) => void;
}) {
  const ui = useTranslations("App.Seo");
  const labelId = useId();
  const baseId = useId();
  const [openLever, setOpenLever] = useState<string | null>(null);
  if (!levers.length) return null;

  const activeCount = levers.filter((row) => row.status === "in_plan").length;
  const heldCount = levers.length - activeCount;
  const totalSteps = levers.reduce((sum, row) => sum + row.stepCount, 0);

  return (
    <div data-testid="seo-plan-posture" className="min-w-0 space-y-3">
      <div className="space-y-0.5">
        <h4
          id={labelId}
          className="text-foreground text-xs font-semibold tracking-wide uppercase"
        >
          {ui("planMessage.posture.label")}
        </h4>
        <p className="text-muted-foreground text-xs">
          {heldCount > 0
            ? ui("planMessage.posture.introMixed", {
                active: activeCount,
                held: heldCount,
              })
            : ui("planMessage.posture.introActive", {
                active: activeCount,
                steps: totalSteps,
              })}
        </p>
      </div>
      <ul
        role="list"
        aria-labelledby={labelId}
        className="border-border divide-border overflow-hidden rounded-xl border divide-y"
      >
        {levers.map((row) => {
          const active = row.status === "in_plan";
          const leverName = ui(`planMessage.levers.${row.lever}`);
          const hasActions = active || Boolean(onAskLever);
          const hasPanel = row.steps.length > 0 || hasActions;
          const isOpen = hasPanel && openLever === row.lever;
          const panelId = `${baseId}-${row.lever}`;
          const rowGridClass =
            "grid w-full grid-cols-1 gap-x-4 gap-y-2 px-4 py-3.5 text-left text-sm sm:grid-cols-[9.5rem_minmax(5.5rem,max-content)_minmax(0,1fr)_auto] sm:items-center";
          const rowContent = (
            <>
              <span className="flex min-w-0 items-center gap-2.5 font-semibold">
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
              </span>
              <span>
                <span
                  className={cn(
                    "inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap",
                    active
                      ? "bg-quinary text-foreground"
                      : "bg-senary text-muted-foreground border-border border",
                  )}
                >
                  {active
                    ? ui("planMessage.posture.pushNow")
                    : ui("planMessage.posture.hold")}
                </span>
              </span>
              <span
                lang="en"
                className={cn(
                  "text-muted-foreground min-w-0 break-words",
                  hasPanel && !isOpen && "line-clamp-2",
                )}
              >
                {row.why}
              </span>
              <span className="flex shrink-0 items-center justify-between gap-2 sm:justify-end">
                <span className="text-foreground text-xs font-medium whitespace-nowrap tabular-nums">
                  {active && row.stepCount > 0
                    ? ui("planMessage.posture.stepCount", {
                        count: row.stepCount,
                      })
                    : active
                      ? ui("tabs.actions")
                      : ui("planMessage.posture.holdShort")}
                </span>
                {hasPanel ? (
                  <ChevronDown
                    aria-hidden
                    className={cn(
                      "text-muted-foreground size-4 shrink-0 transition-transform duration-150 motion-reduce:transition-none",
                      isOpen && "rotate-180",
                    )}
                  />
                ) : null}
              </span>
            </>
          );
          return (
            <li
              key={row.lever}
              data-lever-status={row.status}
              className="min-w-0"
            >
              {hasPanel ? (
                <button
                  type="button"
                  aria-expanded={isOpen}
                  aria-controls={isOpen ? panelId : undefined}
                  onClick={() => setOpenLever(isOpen ? null : row.lever)}
                  className={cn(
                    rowGridClass,
                    "hover:bg-senary focus-visible:ring-ring transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset",
                    isOpen && "bg-senary",
                  )}
                >
                  {rowContent}
                </button>
              ) : (
                <div className={rowGridClass}>{rowContent}</div>
              )}
              {isOpen ? (
                <div
                  id={panelId}
                  data-testid={`seo-plan-lever-detail-${row.lever}`}
                  className="bg-senary border-border space-y-3 border-t px-4 py-4 sm:px-5"
                >
                  {row.steps.length > 0 ? (
                    <ol className="space-y-2.5">
                      {row.steps.map((step) => {
                        const pageName = step.pageUrl
                          ? seoPageName(
                              step.pageUrl,
                              siteUrl ?? null,
                              ui("pages.home"),
                            )
                          : null;
                        const linkedAction = step.actions[0];
                        const cardBody = (
                          <>
                            <span className="flex flex-wrap items-start justify-between gap-2">
                              <span
                                lang="en"
                                className="text-foreground min-w-0 flex-1 text-sm leading-snug font-medium break-words"
                              >
                                {step.action}
                              </span>
                              <span className="flex shrink-0 items-center gap-1.5">
                                {step.priority ? (
                                  <span className="bg-senary text-muted-foreground rounded-full px-2 py-0.5 text-xs font-medium">
                                    {ui(
                                      `planMessage.priority.${step.priority}`,
                                    )}
                                  </span>
                                ) : null}
                                {linkedAction && onInspectAction ? (
                                  <ChevronRight
                                    aria-hidden
                                    className="text-muted-foreground size-4"
                                  />
                                ) : null}
                              </span>
                            </span>
                            {pageName ? (
                              <span className="text-muted-foreground block text-xs break-all">
                                {pageName}
                              </span>
                            ) : null}
                            {step.why ? (
                              <span
                                lang="en"
                                className="text-muted-foreground block max-w-prose text-xs leading-relaxed break-words"
                              >
                                {step.why}
                              </span>
                            ) : null}
                          </>
                        );
                        return (
                          <li
                            key={`${row.lever}-${step.index}`}
                            className="bg-background border-border overflow-hidden rounded-lg border"
                          >
                            {linkedAction && onInspectAction ? (
                              <button
                                type="button"
                                onClick={(event) =>
                                  onInspectAction(
                                    linkedAction,
                                    event.currentTarget,
                                  )
                                }
                                className="hover:bg-senary focus-visible:ring-ring block w-full space-y-1.5 p-3.5 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset"
                              >
                                {cardBody}
                              </button>
                            ) : (
                              <div className="space-y-1.5 p-3.5">
                                {cardBody}
                              </div>
                            )}
                          </li>
                        );
                      })}
                    </ol>
                  ) : null}
                  {hasActions ? (
                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      {active
                        ? (() => {
                            const firstLinkedAction = row.steps.find(
                              (step) => step.actions[0],
                            )?.actions[0];
                            return firstLinkedAction && onInspectAction ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={(event) =>
                                  onInspectAction(
                                    firstLinkedAction,
                                    event.currentTarget,
                                  )
                                }
                              >
                                {ui("planMessage.posture.viewDetails")}
                                <ArrowRight aria-hidden className="size-3.5" />
                              </Button>
                            ) : (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={onOpenActions}
                              >
                                {ui("planMessage.posture.openInActions")}
                                <ArrowRight aria-hidden className="size-3.5" />
                              </Button>
                            );
                          })()
                        : null}
                      {onAskLever ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => onAskLever(row)}
                          aria-label={
                            active
                              ? ui("planMessage.posture.askActiveLeverAria", {
                                  lever: leverName,
                                })
                              : ui("planMessage.posture.askLeverAria", {
                                  lever: leverName,
                                })
                          }
                        >
                          <MessageSquare aria-hidden className="size-3.5" />
                          {active
                            ? ui("planMessage.posture.askAbout", {
                                lever: leverName,
                              })
                            : ui("planMessage.posture.askHold", {
                                lever: leverName,
                              })}
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
