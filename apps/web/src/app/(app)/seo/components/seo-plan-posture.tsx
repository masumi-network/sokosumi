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
  TrendingUp,
  Wrench,
} from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type {
  SeoPlanLeverKey,
  SeoPlanLeverSummary,
  SeoPlanMessageStep,
  SeoPlanPriority,
  SeoPlanStepDiffStatus,
} from "./seo-plan-message-model";
import { SeoTooltip, seoPageName } from "./seo-shared";
import { seoKeywordDemand } from "./seo-summary-model";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

const TOP_DEMAND_ROWS = 5;

const LEVER_ICON: Record<SeoPlanLeverSummary["lever"], LucideIcon> = {
  foundations: Wrench,
  content: FileText,
  internal_links: Link2,
  authority: Globe,
  measurement: BarChart3,
};

const QUIET_PRIORITY_CLASS =
  "bg-background border-border text-muted-foreground border";

const PRIORITY_STYLE: Record<
  SeoPlanPriority,
  { icon: LucideIcon; className: string }
> = {
  high: { icon: ArrowUp, className: "bg-chart-2-quinary text-foreground" },
  medium: { icon: Minus, className: QUIET_PRIORITY_CLASS },
  low: { icon: ArrowDown, className: QUIET_PRIORITY_CLASS },
  uncertain: { icon: HelpCircle, className: QUIET_PRIORITY_CLASS },
};

/**
 * Normalizes a page URL relative to the audited site even when one has a `www.` prefix and the other does not,
 * so expanded steps and suggested questions show clean short paths like `/guides/cycle-count` instead of full URLs.
 */
function compactPageLabel(
  url: string,
  siteUrl: string | null | undefined,
  home: string,
): string {
  if (siteUrl) {
    try {
      const page = new URL(url);
      const normalizedSite = siteUrl.includes("://")
        ? siteUrl
        : `https://${siteUrl}`;
      const site = new URL(normalizedSite);
      if (
        page.hostname.replace(/^www\./i, "").toLowerCase() ===
        site.hostname.replace(/^www\./i, "").toLowerCase()
      ) {
        const path = `${page.pathname}${page.search}`;
        return path === "/" ? home : path;
      }
    } catch {
      // Fall back to standard formatter below.
    }
  }
  return seoPageName(url, siteUrl ?? null, home);
}

/**
 * Full-width top-5 search demand bars displayed below Key signals inside the Strategy brief,
 * with clickable keywords that jump straight to the Rankings tab filtered to that keyword.
 */
export function SeoPlanDemandSample({
  model,
  onSelectKeyword,
}: {
  model: SeoWorkspaceModel;
  onSelectKeyword?: () => void;
}) {
  const ui = useTranslations("App.Seo");
  const format = useFormatter();
  const headingId = useId();
  const demand = seoKeywordDemand(model.data, TOP_DEMAND_ROWS);
  if (!demand.rows.length) return null;

  const totalVolume = demand.rows.reduce((sum, row) => sum + row.volume, 0);
  const rankedCount = demand.rows.filter((row) => row.best !== null).length;

  return (
    <section
      data-testid="seo-plan-demand-sample"
      aria-labelledby={headingId}
      className="border-border min-w-0 space-y-4 border-t pt-7"
    >
      <div className="space-y-1">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h4
            id={headingId}
            className="text-foreground flex items-center gap-2 text-sm font-semibold tracking-tight"
          >
            <TrendingUp
              aria-hidden
              className="text-muted-foreground size-4 shrink-0"
            />
            <span>{ui("planMessage.demand.title")}</span>
          </h4>
          <span className="text-muted-foreground text-xs">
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
      <div className="bg-senary border-border rounded-xl border p-4 sm:p-5">
        <ul role="list" className="space-y-3">
          {demand.rows.map((row) => {
            const ratio = Math.max(
              4,
              Math.min(100, Math.round((row.volume / demand.max) * 100)),
            );
            return (
              <li
                key={`${row.keyword}:${row.countryCode}:${row.languageCode}`}
                className="space-y-1.5 tabular-nums"
              >
                <div className="flex items-baseline justify-between gap-3 text-xs">
                  <button
                    type="button"
                    lang="en"
                    title={row.keyword}
                    onClick={() => {
                      model.setKeywordSearch(row.keyword);
                      void model.setFilters({ tab: "keywords" });
                      onSelectKeyword?.();
                    }}
                    className="text-foreground focus-visible:ring-ring hit-area min-w-0 truncate rounded-sm text-left font-medium underline-offset-4 outline-none hover:underline focus-visible:ring-2"
                  >
                    {row.keyword}
                  </button>
                  <span className="text-muted-foreground shrink-0 whitespace-nowrap">
                    {ui("planMessage.demand.volumePerMonth", {
                      volume: format.number(row.volume),
                    })}
                    {" · "}
                    {row.best !== null ? (
                      <span className="text-foreground font-medium">
                        {ui("planMessage.demand.rank", { rank: row.best })}
                      </span>
                    ) : (
                      ui("planMessage.demand.notRanked")
                    )}
                  </span>
                </div>
                <div className="bg-background border-border h-1.5 overflow-hidden rounded-full border">
                  <div
                    className="bg-chart-4 h-full rounded-full"
                    style={{ width: `${ratio}%` }}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}

/**
 * Clickable strategic focus areas: each row expands inline to reveal the concrete
 * priority steps under that pillar (each clickable to open action details in chat)
 * and context-relevant follow-up question suggestions.
 */
export function SeoPlanPosture({
  levers,
  siteUrl,
  openLever: controlledOpenLever,
  onOpenLeverChange,
  moreActionsByLever,
  stepComparison,
  onOpenCategoryActions,
  onInspectAction,
  onInspectStep,
  onAskQuestion,
  onAskLever,
  compact = false,
}: {
  levers: readonly SeoPlanLeverSummary[];
  siteUrl?: string | null;
  /** Optional controlled open lever (e.g. opened from a linked Key signal card). */
  openLever?: string | null;
  onOpenLeverChange?: (lever: string | null) => void;
  /** Count of additional open actions outside First wave for each strategic focus category. */
  moreActionsByLever?: Partial<Record<SeoPlanLeverKey, number>>;
  /** Optional comparison status ("new" | "carried") per step index against the previous audit. */
  stepComparison?: ReadonlyMap<number, SeoPlanStepDiffStatus> | null;
  /** Opens the Actions tab pre-filtered to this strategic focus category. */
  onOpenCategoryActions?: (lever: SeoPlanLeverKey) => void;
  onInspectAction?: (action: ProjectSeoAction, trigger: HTMLElement) => void;
  /** Opens a details popup for any priority step, including Content, Internal links, Authority, and Measurement. */
  onInspectStep?: (
    step: SeoPlanMessageStep,
    lever: SeoPlanLeverKey,
    trigger: HTMLElement,
  ) => void;
  /** Prefills a context-relevant question grounded in this pillar's concrete steps. */
  onAskQuestion?: (question: string) => void;
  /** Prefills the held/fallback lever question (used for held pillars & task-audience briefs). */
  onAskLever?: (lever: SeoPlanLeverSummary) => void;
  /** Compact layout for narrower containers like the floating chat sheet. */
  compact?: boolean;
}) {
  const ui = useTranslations("App.Seo");
  const labelId = useId();
  const baseId = useId();
  const [localOpenLever, setLocalOpenLever] = useState<string | null>(null);
  const openLever =
    controlledOpenLever !== undefined ? controlledOpenLever : localOpenLever;
  const setOpenLever = onOpenLeverChange ?? setLocalOpenLever;
  if (!levers.length) return null;

  const activeCount = levers.filter(
    (row) => row.status === "in_plan" && !row.allStepsDismissed,
  ).length;
  const heldCount = levers.filter((row) => row.status === "not_now").length;
  const dismissedCount = levers.filter((row) =>
    Boolean(row.allStepsDismissed),
  ).length;
  // Show the "Focus now" pill only when there are also held or dismissed rows to contrast against.
  const showFocusNowPill = heldCount > 0 || dismissedCount > 0;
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
          <Target
            aria-hidden
            className="text-muted-foreground size-4 shrink-0"
          />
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
          const allDismissed = Boolean(row.allStepsDismissed);
          const active = row.status === "in_plan" && !allDismissed;
          const leverName = ui(`planMessage.levers.${row.lever}`);
          const LeverIcon = Object.hasOwn(LEVER_ICON, row.lever)
            ? LEVER_ICON[row.lever]
            : Target;
          const moreInCategory = moreActionsByLever?.[row.lever] ?? 0;
          const canOpenCategory = Boolean(
            onOpenCategoryActions && (moreInCategory > 0 || row.stepCount > 0),
          );
          const canAsk = Boolean(onAskQuestion || onAskLever);
          const hasPanel = row.steps.length > 0 || canAsk || canOpenCategory;
          const isOpen = hasPanel && openLever === row.lever;
          const panelId = `${baseId}-${row.lever}`;

          // Build 3-4 short, natural, context-aware follow-up questions tailored to this pillar's real page/query/steps.
          const contextQuestions: string[] = [];
          if (active && onAskQuestion) {
            const leadStep = row.steps[0];
            const leadPage = leadStep?.pageUrl
              ? compactPageLabel(leadStep.pageUrl, siteUrl, ui("pages.home"))
              : null;
            const leadQuery = row.steps
              .flatMap((step) => step.queries ?? [])
              .find((query) => query.trim().length > 0)
              ?.trim();

            if (row.lever === "foundations") {
              contextQuestions.push(
                leadPage
                  ? ui("planMessage.posture.questions.foundationsFastestPage", {
                      page: leadPage,
                    })
                  : ui("planMessage.posture.questions.foundationsFastest"),
                leadPage
                  ? ui("planMessage.posture.questions.foundationsDraftPage", {
                      page: leadPage,
                    })
                  : ui("planMessage.posture.questions.foundationsDraft"),
              );
              if (row.steps.length > 1) {
                contextQuestions.push(
                  ui("planMessage.posture.questions.foundationsOrder", {
                    count: row.steps.length,
                  }),
                );
              }
              contextQuestions.push(
                ui("planMessage.posture.questions.foundationsVerify"),
              );
            } else if (row.lever === "content") {
              if (leadQuery) {
                contextQuestions.push(
                  ui("planMessage.posture.questions.contentQuery", {
                    query: leadQuery,
                  }),
                );
              }
              contextQuestions.push(
                leadPage
                  ? ui("planMessage.posture.questions.contentDraftPage", {
                      page: leadPage,
                    })
                  : ui("planMessage.posture.questions.contentDraft"),
                ui("planMessage.posture.questions.contentCompetitors"),
                ui("planMessage.posture.questions.contentUpside"),
              );
            } else if (row.lever === "internal_links") {
              contextQuestions.push(
                leadPage
                  ? ui("planMessage.posture.questions.linksFromPage", {
                      page: leadPage,
                    })
                  : ui("planMessage.posture.questions.linksGeneral"),
                ui("planMessage.posture.questions.linksAnchor"),
                ui("planMessage.posture.questions.linksOffer"),
              );
            } else if (row.lever === "authority") {
              contextQuestions.push(
                ui("planMessage.posture.questions.authorityDirectories"),
                ui("planMessage.posture.questions.authorityPitch"),
                ui("planMessage.posture.questions.authorityCompare"),
              );
            } else {
              contextQuestions.push(
                ui("planMessage.posture.questions.measurementTrack"),
                ui("planMessage.posture.questions.measurementMetrics"),
                ui("planMessage.posture.questions.measurementTimeline"),
              );
            }
          }

          const rowGridClass = cn(
            "flex w-full flex-col gap-2 px-4 py-4 text-left text-sm",
            !compact && "sm:px-5",
          );
          const statusTooltip = ui(
            allDismissed
              ? "tooltips.postureDismissed"
              : active
                ? "tooltips.postureFocus"
                : "tooltips.postureHold",
          );
          const moreBadge =
            moreInCategory > 0 ? (
              <SeoTooltip content={ui("tooltips.postureMore")}>
                <span className="bg-background border-border text-muted-foreground text-2xs inline-flex items-center rounded-full border px-2 py-0.5 font-medium whitespace-nowrap tabular-nums">
                  {ui("planMessage.posture.moreCount", {
                    count: moreInCategory,
                  })}
                </span>
              </SeoTooltip>
            ) : null;
          const rowContent = (
            <>
              <span className="flex w-full flex-wrap items-center gap-x-2.5 gap-y-1.5">
                <span className="flex min-w-0 items-center gap-2 font-semibold">
                  <LeverIcon
                    aria-hidden
                    className={cn(
                      "size-4 shrink-0",
                      active ? "text-foreground" : "text-muted-foreground",
                    )}
                  />
                  <span className="text-foreground truncate">{leverName}</span>
                </span>
                {!active || showFocusNowPill ? (
                  <SeoTooltip content={statusTooltip}>
                    <span
                      className={cn(
                        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium whitespace-nowrap",
                        active
                          ? "bg-quinary dark:bg-quaternary border-border text-foreground"
                          : "bg-background border-border text-muted-foreground",
                      )}
                    >
                      {active || allDismissed ? null : (
                        <Pause aria-hidden className="size-2.5 shrink-0" />
                      )}
                      {allDismissed
                        ? ui("actions.dismissed.chip")
                        : active
                          ? ui("planMessage.posture.pushNow")
                          : ui("planMessage.posture.hold")}
                    </span>
                  </SeoTooltip>
                ) : null}
                <span className="ms-auto flex shrink-0 items-center gap-2">
                  {active ? (
                    <span className="flex items-center gap-2 whitespace-nowrap tabular-nums">
                      <span className="text-foreground text-xs font-medium">
                        {row.stepCount > 0
                          ? ui("planMessage.posture.stepCount", {
                              count: row.stepCount,
                            })
                          : ui("tabs.actions")}
                      </span>
                      {moreBadge}
                    </span>
                  ) : (
                    moreBadge
                  )}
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
              </span>
              {row.why ? (
                <span
                  lang="en"
                  className={cn(
                    "text-muted-foreground block max-w-prose text-xs leading-relaxed break-words sm:text-sm",
                    hasPanel && !isOpen && "line-clamp-2",
                  )}
                >
                  {row.why}
                </span>
              ) : null}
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
                  tabIndex={-1}
                  data-testid={`seo-plan-lever-detail-${row.lever}`}
                  className={cn(
                    "bg-senary border-border space-y-4 border-t outline-none",
                    compact ? "p-3 sm:p-4" : "px-4 py-4 sm:px-5 sm:py-5",
                  )}
                >
                  {row.steps.length > 0 ? (
                    <ol className="space-y-3">
                      {row.steps.map((step) => {
                        const pageName = step.pageUrl
                          ? compactPageLabel(
                              step.pageUrl,
                              siteUrl,
                              ui("pages.home"),
                            )
                          : null;
                        const linkedAction = step.actions[0];
                        const canInspect = Boolean(
                          (linkedAction && onInspectAction) || onInspectStep,
                        );
                        const priorityMeta =
                          step.priority &&
                          Object.hasOwn(PRIORITY_STYLE, step.priority)
                            ? PRIORITY_STYLE[step.priority]
                            : null;
                        const PriorityIcon = priorityMeta?.icon;
                        const diffStatus = stepComparison?.get(step.index);
                        const cardBody = (
                          <>
                            <span className="flex flex-wrap items-start justify-between gap-2.5">
                              <span
                                lang="en"
                                className="text-foreground min-w-0 flex-1 basis-40 text-sm leading-snug font-medium break-words"
                              >
                                {step.action}
                              </span>
                              <span className="flex shrink-0 items-center gap-2">
                                {diffStatus ? (
                                  <SeoTooltip
                                    content={ui(
                                      diffStatus === "new"
                                        ? "tooltips.stepNew"
                                        : "tooltips.stepCarriedOver",
                                    )}
                                  >
                                    <span
                                      data-testid={`seo-plan-step-diff-${diffStatus}`}
                                      className={cn(
                                        "inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium",
                                        diffStatus === "new"
                                          ? "bg-quinary text-foreground dark:bg-quaternary"
                                          : "bg-background border-border text-muted-foreground border",
                                      )}
                                    >
                                      {ui(
                                        diffStatus === "new"
                                          ? "planMessage.posture.stepStatusNew"
                                          : "planMessage.posture.stepStatusCarried",
                                      )}
                                    </span>
                                  </SeoTooltip>
                                ) : null}
                                {step.priority &&
                                priorityMeta &&
                                PriorityIcon ? (
                                  <SeoTooltip
                                    content={ui(
                                      `planMessage.priorityHint.${step.priority}`,
                                    )}
                                  >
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
                                  </SeoTooltip>
                                ) : null}
                                {canInspect ? (
                                  <ChevronRight
                                    aria-hidden
                                    className="text-muted-foreground size-4"
                                  />
                                ) : null}
                              </span>
                            </span>
                            {pageName ? (
                              <span className="text-muted-foreground flex items-center gap-1.5 text-xs [overflow-wrap:anywhere]">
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
                            {canInspect ? (
                              <button
                                type="button"
                                onClick={(event) => {
                                  if (linkedAction && onInspectAction) {
                                    onInspectAction(
                                      linkedAction,
                                      event.currentTarget,
                                    );
                                  } else {
                                    onInspectStep?.(
                                      step,
                                      row.lever,
                                      event.currentTarget,
                                    );
                                  }
                                }}
                                className={cn(
                                  "hover:bg-accent focus-visible:ring-ring block w-full space-y-2 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset",
                                  compact ? "p-3" : "p-4",
                                )}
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
                  {canAsk || canOpenCategory ? (
                    <div className="space-y-3 pt-1">
                      {canAsk ? (
                        <div className="flex flex-wrap items-center gap-2">
                          {contextQuestions.length > 0 && onAskQuestion ? (
                            contextQuestions.map((question) => (
                              <button
                                key={question}
                                type="button"
                                onClick={() => onAskQuestion(question)}
                                className="bg-background border-border text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-ring press inline-flex min-h-8 max-w-full items-center gap-1.5 rounded-full border px-3 py-1 text-left text-xs transition-colors outline-none focus-visible:ring-2 max-sm:min-h-10"
                              >
                                <MessageSquare
                                  aria-hidden
                                  className="size-3.5 shrink-0"
                                />
                                <span className="min-w-0 break-words">
                                  {question}
                                </span>
                              </button>
                            ))
                          ) : onAskLever ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              onClick={() => onAskLever(row)}
                              aria-label={
                                row.status === "in_plan"
                                  ? ui(
                                      "planMessage.posture.askActiveLeverAria",
                                      {
                                        lever: leverName,
                                      },
                                    )
                                  : ui("planMessage.posture.askLeverAria", {
                                      lever: leverName,
                                    })
                              }
                            >
                              <MessageSquare aria-hidden className="size-3.5" />
                              {row.status === "in_plan"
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
                      {canOpenCategory && onOpenCategoryActions ? (
                        <div className="border-border flex items-center justify-end border-t pt-3">
                          <button
                            type="button"
                            onClick={() => onOpenCategoryActions(row.lever)}
                            className="text-muted-foreground hover:text-foreground focus-visible:ring-ring hit-area inline-flex items-center gap-1.5 rounded-sm text-xs font-medium underline-offset-4 transition-colors outline-none hover:underline focus-visible:ring-2 max-sm:min-h-10"
                          >
                            <span>
                              {moreInCategory > 0
                                ? ui("planMessage.posture.moreInCategory", {
                                    count: moreInCategory,
                                    lever: leverName,
                                  })
                                : ui("planMessage.posture.openCategory", {
                                    lever: leverName,
                                  })}
                            </span>
                            <ArrowRight
                              aria-hidden
                              className="size-3.5 shrink-0"
                            />
                          </button>
                        </div>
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
