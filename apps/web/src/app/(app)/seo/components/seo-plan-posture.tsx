"use client";

import type { ProjectSeoAction } from "@sokosumi/core-client";
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  BarChart3,
  ChevronDown,
  ChevronRight,
  FileText,
  Globe,
  HelpCircle,
  Link2,
  type LucideIcon,
  MessageSquare,
  Minus,
  Pause,
  Target,
  Wrench,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type {
  SeoPlanLeverSummary,
  SeoPlanPriority,
} from "./seo-plan-message-model";
import { seoPageName } from "./seo-shared";

const DEFAULT_LEVER_STYLE: { icon: LucideIcon; activeIconClass: string } = {
  icon: Target,
  activeIconClass: "text-muted-foreground",
};

const LEVER_STYLE: Record<
  SeoPlanLeverSummary["lever"],
  { icon: LucideIcon; activeIconClass: string }
> = {
  foundations: { icon: Wrench, activeIconClass: "text-status-warning" },
  content: { icon: FileText, activeIconClass: "text-status-info" },
  internal_links: { icon: Link2, activeIconClass: "text-status-success" },
  authority: { icon: Globe, activeIconClass: "text-status-info" },
  measurement: { icon: BarChart3, activeIconClass: "text-status-success" },
};

const PRIORITY_STYLE: Record<
  SeoPlanPriority,
  { icon: LucideIcon; className: string }
> = {
  high: {
    icon: ArrowUp,
    className: "bg-chart-2-quinary text-status-destructive",
  },
  medium: {
    icon: Minus,
    className: "bg-chart-3-quinary text-status-warning",
  },
  low: {
    icon: ArrowDown,
    className: "bg-senary text-muted-foreground",
  },
  uncertain: {
    icon: HelpCircle,
    className: "bg-senary text-muted-foreground",
  },
};

/**
 * Clickable strategic focus areas: each row expands inline to reveal the full reasoning,
 * concrete priority steps under that pillar, and direct actions (View details popup or Ask).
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
    <div
      data-testid="seo-plan-posture"
      className="border-border min-w-0 space-y-4 border-t pt-7"
    >
      <div className="space-y-1">
        <h4
          id={labelId}
          className="text-foreground flex items-center gap-2 text-sm font-semibold tracking-tight"
        >
          <Target aria-hidden className="text-status-success size-4 shrink-0" />
          <span>{ui("planMessage.posture.label")}</span>
        </h4>
        <p className="text-muted-foreground text-xs leading-relaxed">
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
          const leverStyle = Object.hasOwn(LEVER_STYLE, row.lever)
            ? LEVER_STYLE[row.lever]
            : DEFAULT_LEVER_STYLE;
          const LeverIcon = leverStyle.icon;
          const hasActions = active || Boolean(onAskLever);
          const hasPanel = row.steps.length > 0 || hasActions;
          const isOpen = hasPanel && openLever === row.lever;
          const panelId = `${baseId}-${row.lever}`;
          const rowGridClass =
            "grid w-full grid-cols-1 gap-x-5 gap-y-2.5 px-4 py-4 text-left text-sm sm:grid-cols-[10.5rem_minmax(6.5rem,max-content)_minmax(0,1fr)_auto] sm:items-start sm:px-5";
          const rowContent = (
            <>
              <span className="flex min-w-0 items-center gap-2.5 pt-0.5 font-semibold">
                <LeverIcon
                  aria-hidden
                  className={cn(
                    "size-4 shrink-0",
                    active
                      ? leverStyle.activeIconClass
                      : "text-muted-foreground",
                  )}
                />
                <span className="text-foreground truncate">{leverName}</span>
              </span>
              <span className="pt-0.5">
                <span
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium whitespace-nowrap",
                    active
                      ? "bg-background border-control-border text-foreground"
                      : "bg-senary border-border text-muted-foreground",
                  )}
                >
                  {active ? (
                    <span
                      aria-hidden
                      className="bg-semantic-success size-1.5 shrink-0 rounded-full"
                    />
                  ) : (
                    <Pause aria-hidden className="size-2.5 shrink-0" />
                  )}
                  {active
                    ? ui("planMessage.posture.pushNow")
                    : ui("planMessage.posture.hold")}
                </span>
              </span>
              <span
                lang="en"
                className={cn(
                  "text-muted-foreground min-w-0 leading-relaxed break-words",
                  hasPanel && !isOpen && "line-clamp-2",
                )}
              >
                {row.why}
              </span>
              <span className="flex shrink-0 items-center justify-between gap-2 pt-0.5 sm:justify-end">
                <span
                  className={cn(
                    "text-xs font-medium whitespace-nowrap tabular-nums",
                    active ? "text-foreground" : "text-muted-foreground",
                  )}
                >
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
                  className="bg-senary border-border space-y-4 border-t px-4 py-4 sm:px-5 sm:py-5"
                >
                  {row.steps.length > 0 ? (
                    <ol className="space-y-3">
                      {row.steps.map((step) => {
                        const pageName = step.pageUrl
                          ? seoPageName(
                              step.pageUrl,
                              siteUrl ?? null,
                              ui("pages.home"),
                            )
                          : null;
                        const linkedAction = step.actions[0];
                        const priorityMeta =
                          step.priority &&
                          Object.hasOwn(PRIORITY_STYLE, step.priority)
                            ? PRIORITY_STYLE[step.priority]
                            : null;
                        const PriorityIcon = priorityMeta?.icon;
                        const cardBody = (
                          <>
                            <span className="flex flex-wrap items-start justify-between gap-2.5">
                              <span
                                lang="en"
                                className="text-foreground min-w-0 flex-1 text-sm leading-snug font-medium break-words"
                              >
                                {step.action}
                              </span>
                              <span className="flex shrink-0 items-center gap-2">
                                {step.priority &&
                                priorityMeta &&
                                PriorityIcon ? (
                                  <span
                                    className={cn(
                                      "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium",
                                      priorityMeta.className,
                                    )}
                                  >
                                    <PriorityIcon
                                      aria-hidden
                                      className="size-3 shrink-0"
                                    />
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
                              <span className="text-muted-foreground flex items-center gap-1.5 text-xs break-all">
                                <FileText
                                  aria-hidden
                                  className="size-3 shrink-0"
                                />
                                <span>{pageName}</span>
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
                                className="hover:bg-senary focus-visible:ring-ring block w-full space-y-2 p-4 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset"
                              >
                                {cardBody}
                              </button>
                            ) : (
                              <div className="space-y-2 p-4">{cardBody}</div>
                            )}
                          </li>
                        );
                      })}
                    </ol>
                  ) : null}
                  {hasActions ? (
                    <div className="flex flex-wrap items-center gap-2.5 pt-1">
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
