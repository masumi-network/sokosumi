"use client";

import {
  ArrowRight,
  Compass,
  GitCompareArrows,
  Globe,
  ListChecks,
  PauseCircle,
  RefreshCw,
} from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { type ReactNode, type RefObject, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Favicon } from "@/components/ui/favicon";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import {
  useSeoResultFormatter,
  useSeoResultTranslations,
} from "@/i18n/use-seo-result-translations";
import { cn } from "@/lib/utils";
import { buildFaviconCandidates } from "@/lib/utils/url";
import { SeoActionDialog } from "./seo-agent-steps";
import { currentDiscoveryResult } from "./seo-audit-discovery";
import { seoAuditName } from "./seo-audit-name";
import { SeoAgentOrb } from "./seo-chat-turn";
import { seoOverviewModel } from "./seo-overview-model";
import { SeoPlanInsights } from "./seo-plan-brief";
import {
  type SeoPlanLeverKey,
  type SeoPlanLeverSummary,
  type SeoPlanMessageModel,
  seoActionLever,
  seoComparePlanSteps,
  seoEvidenceLever,
  seoPlanIsMechanicalFallback,
  seoPlanLead,
  seoPlanMessage,
  seoStepLeverMap,
} from "./seo-plan-message-model";
import { SeoPlanDemandSample, SeoPlanPosture } from "./seo-plan-posture";
import { SeoPlanStepDialog } from "./seo-plan-step-dialog";
import { seoPageLabel, seoPageName, seoSiteUrl } from "./seo-shared";
import { seoWorklistEvidence } from "./seo-worklist-evidence";
import type { useSelectedSeoPlan } from "./use-selected-seo-plan";
import { type SeoWorkspaceModel, seoActionKey } from "./use-seo-workspace";

/**
 * Audited site's favicon inside a quiet neutral frame (with Globe fallback),
 * used in audit chat headers so each audit thread is visually tied to its website.
 */
export function SeoAuditFavicon({
  siteUrl,
  alt,
  className,
}: {
  siteUrl: string | null | undefined;
  alt: string;
  className?: string;
}) {
  const sources = siteUrl ? buildFaviconCandidates(siteUrl) : [];
  const fallback = (
    <Globe aria-hidden className="text-muted-foreground size-4 shrink-0" />
  );
  return (
    <span
      className={cn(
        "bg-background border-border inline-flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-lg border",
        className,
      )}
    >
      {sources.length > 0 ? (
        <Favicon
          sources={sources}
          alt={alt}
          size={20}
          className="size-5 rounded-xs"
          fallback={fallback}
        />
      ) : (
        fallback
      )}
    </span>
  );
}

/**
 * Formats the chat title from the active page or audit name plus the selected audit date,
 * since every audit has its own conversation thread.
 */
export function useSeoPlanChatTitle(
  model: SeoWorkspaceModel,
  report: ReturnType<typeof useSelectedSeoPlan>["report"],
) {
  const ui = useTranslations("App.Seo");
  const format = useFormatter();
  const filteredPage = model.filters.pageId
    ? model.data.pages.find((page) => page.id === model.filters.pageId)
    : undefined;
  const siteUrl = seoSiteUrl(model.data);
  const subjectName = filteredPage
    ? (seoPageLabel(model.data, filteredPage.url) ??
      seoPageName(filteredPage.url, siteUrl, ui("pages.home")))
    : seoAuditName(model.data.auditName ?? "", siteUrl ?? "");
  const dateLabel = report
    ? format.dateTime(new Date(report.observedAt), {
        dateStyle: "medium",
        timeZone: "UTC",
      })
    : null;
  const parts = [subjectName || ui("planMessage.authorName"), dateLabel].filter(
    (part): part is string => Boolean(part),
  );
  return {
    title: parts.join(" · "),
    subjectName,
    dateLabel,
  };
}

/**
 * Shared incoming agent Strategy brief bubble rendered on both the Agent tab
 * and at the top of the floating "Ask the SEO agent" sheet.
 */
export function SeoPlanBriefBubble({
  model,
  message,
  previousReport,
  titleRef,
  status,
  compact = false,
  showDemand = true,
  onAskQuestion,
  onAskLever,
  onNavigateToActions,
}: {
  model: SeoWorkspaceModel;
  message: SeoPlanMessageModel;
  /** Earlier report with a written plan for optional step-by-step comparison. */
  previousReport?: ReturnType<typeof useSelectedSeoPlan>["report"];
  /** Focus goes to the strategy headline when a prior control leaves the page. */
  titleRef?: RefObject<HTMLHeadingElement | null>;
  /** Statistics refresh status (or check status when the Checks timeline is hidden). */
  status?: ReactNode;
  /** Compact framing for narrower containers like the floating chat sheet. */
  compact?: boolean;
  /** Suppresses the demand bar sample when the hero Search performance card already renders it. */
  showDemand?: boolean;
  /** Prefills a context-relevant follow-up question in the active chat composer. */
  onAskQuestion?: (question: string) => void;
  /** Prefills a held/fallback lever question in the active chat composer. */
  onAskLever?: (lever: SeoPlanLeverSummary) => void;
  /** Optional extra cleanup when navigating out to Actions or Rankings (e.g. closing the sheet). */
  onNavigateToActions?: () => void;
}) {
  const ui = useTranslations("App.Seo");
  const format = useFormatter();
  const reportText = useSeoResultTranslations("App.Seo");
  const reportFormat = useSeoResultFormatter();
  const [inspectedActionKey, setInspectedActionKey] = useState<string | null>(
    null,
  );
  const [inspectedStepRef, setInspectedStepRef] = useState<{
    index: number;
    lever: SeoPlanLeverKey;
  } | null>(null);
  const [openLever, setOpenLever] = useState<string | null>(null);
  const [comparing, setComparing] = useState(false);
  const bubbleRef = useRef<HTMLDivElement | null>(null);
  const dialogTriggerRef = useRef<HTMLElement | null>(null);
  const jumpingToActionsRef = useRef(false);
  const overview = seoOverviewModel(model.data);
  const previousPlan = previousReport
    ? seoPlanMessage(model.data, previousReport, overview.actionSeverity)
    : null;
  const previousDateLabel = previousReport
    ? format.dateTime(new Date(previousReport.observedAt), {
        dateStyle: "medium",
        timeZone: "UTC",
      })
    : null;
  const planComparison =
    comparing && previousPlan
      ? seoComparePlanSteps(message.steps, previousPlan.steps)
      : null;
  const stepLeverByActionKey = seoStepLeverMap(message);
  const searchResult = currentDiscoveryResult(
    model.data,
    Boolean(model.filters.pageId || model.filters.scopeId),
  );
  const worklistEvidence = seoWorklistEvidence(
    model.data,
    searchResult,
    overview.actions,
    reportText,
    model.reviewDismissals,
  );
  const moreActionsByLever: Partial<Record<SeoPlanLeverKey, number>> = {};
  for (const action of overview.actions) {
    if (
      action.status === "implemented" ||
      action.status === "verified" ||
      message.linkedActionKeys.has(seoActionKey(action))
    ) {
      continue;
    }
    const lever = seoActionLever(
      action,
      model.data.findings,
      stepLeverByActionKey,
    );
    moreActionsByLever[lever] = (moreActionsByLever[lever] ?? 0) + 1;
  }
  for (const item of worklistEvidence) {
    const lever = seoEvidenceLever(item);
    moreActionsByLever[lever] = (moreActionsByLever[lever] ?? 0) + 1;
  }
  const inspectedAction = inspectedActionKey
    ? model.data.actions.find(
        (action) => seoActionKey(action) === inspectedActionKey,
      )
    : undefined;
  if (inspectedActionKey && !inspectedAction) setInspectedActionKey(null);
  const inspectedStep = inspectedStepRef
    ? message.steps.find((step) => step.index === inspectedStepRef.index)
    : undefined;
  if (inspectedStepRef && !inspectedStep) setInspectedStepRef(null);

  const mechanicalFallback = seoPlanIsMechanicalFallback(
    message.summary,
    message.strategy,
    message.thesis,
  );
  const {
    lead: planLead,
    summaryRest,
    directionRest,
  } = seoPlanLead(message.summary, message.strategy, message.thesis);
  const topStep = message.steps[0];
  const activeLevers = message.levers.filter(
    (lever) => lever.status === "in_plan" && !lever.allStepsDismissed,
  );
  const activeLeverNames = activeLevers.map((lever) =>
    ui(`planMessage.levers.${lever.lever}`),
  );
  const fallbackHeadline =
    activeLeverNames.length > 3
      ? ui("planMessage.fallbackHeadlineLeversMore", {
          levers: activeLeverNames.slice(0, 2).join(", "),
          more: activeLeverNames.length - 2,
        })
      : activeLeverNames.length > 0
        ? ui("planMessage.fallbackHeadlineLevers", {
            levers: format.list(activeLeverNames),
          })
        : message.steps.length > 0
          ? ui("planMessage.fallbackHeadlineSteps", {
              steps: message.steps.length,
            })
          : planLead;
  const usesLocalizedFallbackHeadline =
    mechanicalFallback &&
    (activeLeverNames.length > 0 || message.steps.length > 0);
  const fallbackLead =
    activeLevers.length > 0 && message.steps.length > 0
      ? message.remaining.length > 0
        ? ui("planMessage.fallbackSummaryWithMore", {
            levers: activeLevers.length,
            steps: message.steps.length,
            more: message.remaining.length,
          })
        : ui("planMessage.fallbackSummary", {
            levers: activeLevers.length,
            steps: message.steps.length,
          })
      : null;
  const headline = mechanicalFallback
    ? fallbackHeadline
    : planLead || topStep?.action || "";
  const supportingLead = mechanicalFallback ? fallbackLead : null;
  const kickerText = message.thesis?.trim()
    ? ui("planMessage.thesisKicker")
    : mechanicalFallback
      ? ui("planMessage.strategyOverviewKicker")
      : null;

  const openStepCount = Math.max(
    0,
    message.steps.length - message.doneStepCount,
  );
  const totalActionCount = message.steps.length + message.remaining.length;
  const showHandoff =
    totalActionCount > 0 ||
    (model.data.availableActions.canEdit && message.dismissedSteps.length > 0);
  const remainingSeverityText = message.remainingSeverity.length
    ? reportFormat.list(
        message.remainingSeverity.map((part) =>
          reportText("summary.severityCount", {
            count: part.count,
            severity: part.severity,
          }),
        ),
      )
    : null;

  const handoffDetails: string[] = [];
  if (message.steps.length > 0) {
    handoffDetails.push(
      ui("planMessage.handoff.progress", {
        done: message.doneStepCount,
        total: message.steps.length,
      }),
    );
  }
  if (remainingSeverityText) {
    handoffDetails.push(
      ui("planMessage.handoff.waitingOutside", {
        breakdown: remainingSeverityText,
      }),
    );
  }

  const handleOpenActions = () => {
    model.showActions();
    onNavigateToActions?.();
  };

  const handleOpenCategoryActions = (lever: SeoPlanLeverKey) => {
    void model.setFilters({ tab: "actions", focus: lever });
    onNavigateToActions?.();
  };

  const handleSelectSignalLever = (lever: SeoPlanLeverSummary["lever"]) => {
    setOpenLever(lever);
    requestAnimationFrame(() => {
      const target = bubbleRef.current?.querySelector(
        `[data-testid="seo-plan-lever-detail-${lever}"]`,
      );
      if (target instanceof HTMLElement) {
        target.scrollIntoView({ behavior: "smooth", block: "nearest" });
        target.focus({ preventScroll: true });
      }
    });
  };

  return (
    <>
      <div
        ref={bubbleRef}
        data-testid={compact ? "seo-sheet-plan-brief" : undefined}
        className={cn(!compact && "sm:pe-12 lg:pe-20")}
      >
        <div
          className={cn("flex items-start", compact ? "gap-2.5" : "gap-3.5")}
        >
          <SeoAgentOrb
            className={cn(
              "mt-1 hidden sm:block",
              compact ? "size-7" : "size-8",
            )}
          />
          <div
            className={cn(
              HOLDER_ITEM_CLASS,
              "relative min-w-0 flex-1 rounded-3xl shadow-xs sm:rounded-tl-xs",
            )}
          >
            <span
              aria-hidden
              className="bg-background border-border pointer-events-none absolute top-4 -left-1.5 hidden size-3 rotate-45 border-b border-l sm:block"
            />
            <div
              className={cn(
                "min-w-0 overflow-hidden rounded-3xl sm:rounded-tl-xs",
                compact ? "space-y-6 p-4 sm:p-5" : "space-y-8 p-6 sm:p-8",
              )}
            >
              <div className="min-w-0 space-y-3.5">
                {kickerText || (previousPlan && previousDateLabel) ? (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    {kickerText ? (
                      <p className="text-muted-foreground flex items-center gap-2 text-xs font-medium">
                        <Compass
                          aria-hidden
                          className="text-muted-foreground size-4 shrink-0"
                        />
                        <span>{kickerText}</span>
                      </p>
                    ) : (
                      <span />
                    )}
                    {previousPlan && previousDateLabel ? (
                      <button
                        type="button"
                        aria-pressed={comparing}
                        data-testid="seo-plan-compare-toggle"
                        onClick={() => setComparing((current) => !current)}
                        className={cn(
                          "focus-visible:ring-ring inline-flex min-h-7 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors outline-none focus-visible:ring-2 max-sm:min-h-9",
                          comparing
                            ? "bg-quinary border-control-border text-foreground dark:bg-quaternary"
                            : "bg-background border-border text-muted-foreground hover:bg-accent hover:text-foreground",
                        )}
                      >
                        <GitCompareArrows
                          aria-hidden
                          className="size-3.5 shrink-0"
                        />
                        <span>
                          {ui(
                            comparing
                              ? "planMessage.posture.compareActive"
                              : "planMessage.posture.compareToggle",
                            { date: previousDateLabel },
                          )}
                        </span>
                      </button>
                    ) : null}
                  </div>
                ) : null}
                <h3
                  lang={usesLocalizedFallbackHeadline ? undefined : "en"}
                  ref={titleRef}
                  tabIndex={titleRef ? -1 : undefined}
                  className={cn(
                    "text-foreground focus-visible:outline-ring rounded-sm leading-snug font-semibold tracking-tight break-words focus-visible:outline-2",
                    compact ? "text-lg" : "text-xl sm:text-2xl",
                  )}
                >
                  {headline}
                </h3>
                {supportingLead ? (
                  <p className="text-muted-foreground max-w-prose text-sm leading-relaxed break-words">
                    {supportingLead}
                  </p>
                ) : (
                  <>
                    {summaryRest ? (
                      <p
                        lang="en"
                        className="text-muted-foreground max-w-prose text-sm leading-relaxed break-words"
                      >
                        {summaryRest}
                      </p>
                    ) : null}
                    {directionRest ? (
                      <p
                        lang="en"
                        className="text-muted-foreground max-w-prose text-sm leading-relaxed break-words"
                      >
                        {directionRest}
                      </p>
                    ) : null}
                  </>
                )}
                {planComparison && previousDateLabel ? (
                  <p
                    data-testid="seo-plan-compare-summary"
                    className="bg-senary border-border text-muted-foreground rounded-lg border px-3 py-2 text-xs tabular-nums"
                  >
                    {ui("planMessage.posture.compareSummary", {
                      added: planComparison.added,
                      carried: planComparison.carried,
                      resolved: planComparison.resolved,
                      date: previousDateLabel,
                    })}
                  </p>
                ) : null}
                {message.alternative || message.revisit ? (
                  <div className="border-border text-muted-foreground mt-4 space-y-2.5 border-t pt-4 text-xs leading-relaxed">
                    {message.alternative ? (
                      <p className="flex items-start gap-2">
                        <PauseCircle
                          aria-hidden
                          className="text-muted-foreground mt-0.5 size-3.5 shrink-0"
                        />
                        <span className="min-w-0">
                          <span className="text-foreground font-medium">
                            {ui("planMessage.skippedForNow")}
                          </span>{" "}
                          <span lang="en">{message.alternative.option}</span>
                          {message.alternative.whyNot ? (
                            <>
                              {" — "}
                              <span lang="en">
                                {message.alternative.whyNot}
                              </span>
                            </>
                          ) : null}
                        </span>
                      </p>
                    ) : null}
                    {message.revisit ? (
                      <p className="flex items-start gap-2">
                        <RefreshCw
                          aria-hidden
                          className="text-muted-foreground mt-0.5 size-3.5 shrink-0"
                        />
                        <span className="min-w-0">
                          <span className="text-foreground font-medium">
                            {ui("planMessage.revisitWhen")}
                          </span>{" "}
                          <span lang="en">{message.revisit}</span>
                        </span>
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </div>

              <SeoPlanInsights
                insights={message.insights}
                levers={message.levers}
                onSelectLever={handleSelectSignalLever}
              />

              {showDemand ? (
                <SeoPlanDemandSample
                  model={model}
                  onSelectKeyword={onNavigateToActions}
                />
              ) : null}

              <SeoPlanPosture
                levers={message.levers}
                siteUrl={seoSiteUrl(model.data)}
                openLever={openLever}
                onOpenLeverChange={setOpenLever}
                moreActionsByLever={moreActionsByLever}
                stepComparison={planComparison?.statusByIndex ?? null}
                onOpenCategoryActions={handleOpenCategoryActions}
                compact={compact}
                onInspectAction={(action, trigger) => {
                  dialogTriggerRef.current = trigger;
                  jumpingToActionsRef.current = false;
                  setInspectedStepRef(null);
                  setInspectedActionKey(seoActionKey(action));
                }}
                onInspectStep={(step, lever, trigger) => {
                  dialogTriggerRef.current = trigger;
                  jumpingToActionsRef.current = false;
                  setInspectedActionKey(null);
                  setInspectedStepRef({ index: step.index, lever });
                }}
                onAskQuestion={onAskQuestion}
                onAskLever={onAskLever}
              />

              {showHandoff ? (
                <div
                  data-testid={
                    compact
                      ? undefined
                      : message.remaining.length > 0
                        ? "seo-plan-remaining"
                        : "seo-plan-handoff"
                  }
                  className="bg-senary border-border flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 sm:px-5"
                >
                  <div className="flex min-w-0 items-start gap-2.5">
                    <ListChecks
                      aria-hidden
                      className="text-muted-foreground mt-0.5 size-4 shrink-0"
                    />
                    <div className="min-w-0 space-y-0.5">
                      <p className="text-foreground text-sm font-medium">
                        {totalActionCount === 0
                          ? ui("actions.dismissed.title", {
                              count: message.dismissedSteps.length,
                            })
                          : message.remaining.length > 0
                            ? ui("planMessage.handoff.titleWithMore", {
                                firstWave:
                                  openStepCount > 0
                                    ? openStepCount
                                    : message.steps.length,
                                more: message.remaining.length,
                              })
                            : ui("planMessage.handoff.title", {
                                firstWave:
                                  openStepCount > 0
                                    ? openStepCount
                                    : message.steps.length,
                              })}
                      </p>
                      {handoffDetails.length > 0 ? (
                        <p className="text-muted-foreground text-xs">
                          {handoffDetails.join(" · ")}
                        </p>
                      ) : null}
                    </div>
                  </div>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={handleOpenActions}
                    className="text-foreground h-auto min-h-8 max-w-full shrink-0 px-2.5 py-1.5 text-xs font-medium whitespace-normal max-sm:min-h-10"
                  >
                    {totalActionCount > 0
                      ? ui("planMessage.handoff.openActions", {
                          count: totalActionCount,
                        })
                      : ui("tabs.actions")}
                    <ArrowRight aria-hidden className="size-3.5" />
                  </Button>
                </div>
              ) : null}

              {status ? (
                <div className="border-border border-t pt-5 empty:hidden">
                  {status}
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </div>

      <SeoActionDialog
        action={inspectedAction}
        severity={
          inspectedAction ? overview.actionSeverity(inspectedAction) : null
        }
        model={model}
        onClose={() => setInspectedActionKey(null)}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (jumpingToActionsRef.current) {
            jumpingToActionsRef.current = false;
            return;
          }
          const trigger = dialogTriggerRef.current;
          if (trigger?.isConnected) {
            trigger.focus();
          } else {
            titleRef?.current?.focus();
          }
        }}
        onShowInActions={
          inspectedAction
            ? () => {
                const key = seoActionKey(inspectedAction);
                jumpingToActionsRef.current = true;
                setInspectedActionKey(null);
                model.highlightAction(key);
                onNavigateToActions?.();
              }
            : undefined
        }
      />
      <SeoPlanStepDialog
        step={inspectedStep}
        model={model}
        onClose={() => setInspectedStepRef(null)}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (jumpingToActionsRef.current) {
            jumpingToActionsRef.current = false;
            return;
          }
          const trigger = dialogTriggerRef.current;
          if (trigger?.isConnected) {
            trigger.focus();
          } else {
            titleRef?.current?.focus();
          }
        }}
        onShowInActions={
          inspectedStepRef
            ? () => {
                const { lever } = inspectedStepRef;
                jumpingToActionsRef.current = true;
                setInspectedStepRef(null);
                handleOpenCategoryActions(lever);
              }
            : undefined
        }
      />
    </>
  );
}
