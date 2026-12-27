"use client";

import {
  Compass,
  GitCompareArrows,
  Globe,
  PauseCircle,
  RefreshCw,
} from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { type ReactNode, type RefObject, useRef, useState } from "react";
import { Favicon } from "@/components/ui/favicon";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import { useSeoResultTranslations } from "@/i18n/use-seo-result-translations";
import { cn } from "@/lib/utils";
import { buildFaviconCandidates } from "@/lib/utils/url";
import type { SeoTab } from "../seo-query";
import { seoActionsByLever, seoOtherDestinations } from "./seo-action-counts";
import { seoAuditName } from "./seo-audit-name";
import { SeoAgentOrb } from "./seo-chat-turn";
import { seoOverviewModel } from "./seo-overview-model";
import { SeoPlanHandoff } from "./seo-plan-handoff";
import {
  type SeoPlanLeverKey,
  type SeoPlanMessageModel,
  seoComparePlanSteps,
  seoPlanIsMechanicalFallback,
  seoPlanLead,
  seoPlanMessage,
} from "./seo-plan-message-model";
import { SeoPlanStepDialog } from "./seo-plan-step-dialog";
import { SeoPlanWhy } from "./seo-plan-why";
import { seoPageLabel, seoPageName, seoSiteUrl } from "./seo-shared";
import { SeoTooltip } from "./seo-tooltip";
import type { useSelectedSeoPlan } from "./use-selected-seo-plan";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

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
  compact = false,
  inSheet = false,
  onNavigateToActions,
  planControls,
  searchFigures,
}: {
  model: SeoWorkspaceModel;
  message: SeoPlanMessageModel;
  /** Earlier report with a written plan for optional step-by-step comparison. */
  previousReport?: ReturnType<typeof useSelectedSeoPlan>["report"];
  /** Focus goes to the strategy headline when a prior control leaves the page. */
  titleRef?: RefObject<HTMLHeadingElement | null>;
  /** Compact content: no picker or Ask buttons, a smaller title. Older briefs on the page and the floating chat sheet. */
  compact?: boolean;
  /** In the narrow chat sheet: a smaller face and no free gutter. On the page every brief has the width of the agent's replies. */
  inSheet?: boolean;
  /** Optional extra cleanup when navigating out to Actions or Rankings (e.g. closing the sheet). */
  onNavigateToActions?: () => void;
  /** Agent tab only: what the plan rests on, its report picker and its PDF, in the kicker row. Ignored when compact. */
  planControls?: {
    evidence: string | null;
    picker?: ReactNode;
    pdf?: ReactNode;
  };
  /** Agent tab only: how the property does in search, as one row of figures under the lead. Ignored when compact. */
  searchFigures?: ReactNode;
}) {
  const ui = useTranslations("App.Seo");
  const reportText = useSeoResultTranslations("App.Seo");
  const format = useFormatter();
  const [inspectedStepRef, setInspectedStepRef] = useState<{
    index: number;
    lever: SeoPlanLeverKey | null;
  } | null>(null);
  const [comparing, setComparing] = useState(false);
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
  // On the Agent tab and in the chat sheet the brief is the audit's executive summary and says so; older briefs
  // keep their kicker.
  const executiveSummary = !compact || inSheet;
  const kickerText = executiveSummary
    ? null
    : message.thesis?.trim()
      ? ui("planMessage.thesisKicker")
      : mechanicalFallback
        ? ui("planMessage.strategyOverviewKicker")
        : null;

  const handleOpenActions = () => {
    model.showActions();
    onNavigateToActions?.();
  };

  const handleOpenCategoryActions = (lever: SeoPlanLeverKey) => {
    if (!actionsByLever[lever] && destinations[lever]?.kind === "promotion") {
      model.showStrategy(true);
      onNavigateToActions?.();
      return;
    }
    if (actionsByLever[lever]) model.setShownStrategy?.("list");
    else if (
      lever &&
      destinations[lever]?.kind === "dismissed" &&
      model.requestedSection
    )
      model.requestedSection.current = "dismissed";
    void model.setFilters({
      tab: "actions",
      actions: "fixes",
      focus: lever,
      category: null,
      actionsPage: null,
    });
    onNavigateToActions?.();
  };

  const handleOpenTab = (tab: SeoTab) => {
    if (tab === "keywords") model.setKeywordSearch("");
    if (tab === "competitors") model.setCompetitorSearch("");
    void model.setFilters({
      tab,
      ...(tab === "keywords"
        ? {
            keywords: "tracked" as const,
            keywordStatus: "all" as const,
            rankings: null,
          }
        : {}),
      ...(tab === "health" ? { advancedView: "crawl" } : {}),
      ...(tab === "traffic" ? { trafficView: null } : {}),
      ...(tab === "competitors" ? { competitors: null, rankings: null } : {}),
    });
    onNavigateToActions?.();
  };
  const actionsByLever = seoActionsByLever(model, message, reportText);
  const destinations = seoOtherDestinations(model, message);

  const controls = compact ? undefined : planControls;
  // A quiet inline control in the kicker line: the full label is its name and its tooltip.
  const compareLabel = previousDateLabel
    ? ui(
        comparing
          ? "planMessage.posture.compareActive"
          : "planMessage.posture.compareToggle",
        { date: previousDateLabel },
      )
    : null;
  const compareToggle =
    previousPlan && compareLabel ? (
      <SeoTooltip content={compareLabel}>
        <button
          type="button"
          aria-pressed={comparing}
          aria-label={compareLabel}
          data-testid="seo-plan-compare-toggle"
          onClick={() => setComparing((current) => !current)}
          className={cn(
            "focus-visible:ring-ring hover:bg-accent hover:text-foreground inline-flex h-7 items-center gap-1 rounded-md px-1.5 text-xs font-medium transition-colors outline-none focus-visible:ring-2 max-sm:h-auto max-sm:min-h-11",
            comparing
              ? "bg-quinary text-foreground dark:bg-quaternary"
              : "text-muted-foreground",
          )}
        >
          <GitCompareArrows aria-hidden className="size-3.5 shrink-0" />
          <span>{ui("planMessage.posture.compareShort")}</span>
        </button>
      </SeoTooltip>
    ) : null;
  const hasControls = Boolean(
    controls?.picker || controls?.pdf || compareToggle,
  );

  return (
    <>
      <div
        data-testid={inSheet ? "seo-sheet-plan-brief" : undefined}
        className="space-y-1.5"
      >
        {/* The sender line of every agent answer in the thread: the plan is the agent's first message. */}
        <p
          className={cn(
            "text-muted-foreground flex items-center gap-2 px-1 text-xs font-medium",
            inSheet ? "sm:ps-10.5" : "sm:ps-12",
          )}
        >
          <SeoAgentOrb interactive={false} className="size-5 sm:hidden" />
          <span>{ui("planMessage.authorName")}</span>
        </p>
        <div
          // A free gutter on the right, as wide as the reader's own bubbles leave on the left: the card reads as a message
          // from the agent, not as a full-width panel. The narrow sheet keeps its width.
          className={cn(
            "flex items-start",
            inSheet ? "gap-2.5" : "gap-3.5 sm:pe-24",
          )}
        >
          <SeoAgentOrb className="mt-1 hidden size-8 sm:block" />
          <div
            className={cn(
              HOLDER_ITEM_CLASS,
              "relative min-w-0 flex-1 rounded-2xl shadow-xs sm:rounded-ss-xs",
            )}
          >
            <span
              aria-hidden
              className="bg-background border-border pointer-events-none absolute top-4 -left-1.5 hidden size-3 rotate-45 border-b border-l sm:block"
            />
            <div
              className={cn(
                "min-w-0 overflow-hidden rounded-2xl sm:rounded-ss-xs",
                compact
                  ? "space-y-6 p-4 sm:p-5"
                  : "space-y-6 p-4 sm:space-y-8 sm:p-8",
              )}
            >
              <div className="min-w-0 space-y-3.5">
                {executiveSummary ||
                kickerText ||
                controls?.evidence ||
                hasControls ? (
                  // One line on a wide screen: what the plan rests on, then its quiet controls. A phone wraps them.
                  <div className="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                    {executiveSummary || kickerText || controls?.evidence ? (
                      <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 font-medium">
                        {executiveSummary ? (
                          <span
                            data-testid="seo-plan-executive-summary"
                            className="text-foreground font-semibold"
                          >
                            {ui("planMessage.executiveSummary")}
                          </span>
                        ) : null}
                        {kickerText ? (
                          <Compass
                            aria-hidden
                            className="text-muted-foreground size-4 shrink-0"
                          />
                        ) : null}
                        {kickerText ? <span>{kickerText}</span> : null}
                        {controls?.evidence ? (
                          <span
                            data-testid="seo-plan-evidence"
                            className="font-normal tabular-nums"
                          >
                            {kickerText || executiveSummary ? "· " : null}
                            {controls.evidence}
                          </span>
                        ) : null}
                      </p>
                    ) : null}
                    {hasControls ? (
                      <div className="-ms-1.5 flex max-w-full min-w-0 flex-wrap items-center gap-x-0.5 gap-y-1">
                        {controls?.picker}
                        {compareToggle}
                        {controls?.pdf}
                      </div>
                    ) : null}
                  </div>
                ) : null}
                {/* The search numbers lead, as one row of figures: each opens the tab with the full view. The thesis reads them. */}
                {compact ? null : searchFigures}
                {/* The label and the thesis are one block: the gap between them is theirs, not the column's. */}
                <div className="space-y-1.5">
                  {/* Names what the sentence under it is, so the thesis does not start cold. */}
                  {executiveSummary ? (
                    <p className="text-muted-foreground text-xs font-medium">
                      {ui("planMessage.strategyLabel")}
                    </p>
                  ) : null}
                  <h3
                    lang={usesLocalizedFallbackHeadline ? undefined : "en"}
                    ref={titleRef}
                    tabIndex={titleRef ? -1 : undefined}
                    // The plan's thesis is a full sentence, so it reads as lead text: title size made it a wall of bold.
                    className="text-foreground focus-visible:outline-ring max-w-prose rounded-sm text-base leading-relaxed font-normal break-words focus-visible:outline-2"
                  >
                    {headline}
                  </h3>
                </div>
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
                {/* Right under the thesis: the facts it rests on. */}
                {executiveSummary ? (
                  <div className="pt-3 empty:hidden">
                    <SeoPlanWhy
                      part="found"
                      message={message}
                      destinations={destinations}
                      actionsByLever={actionsByLever}
                      onOpenTab={handleOpenTab}
                      onOpenLever={handleOpenCategoryActions}
                    />
                  </div>
                ) : null}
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
              </div>

              {/* The steps come right after the headline: what to do next is the focus, the evidence follows. */}
              <div className="border-border min-w-0 border-t pt-7">
                {/* The steps are their own section: its heading says what follows and how to use it. */}
                {!supportingLead && message.steps.length > 0 ? (
                  <div className="mb-4 space-y-1">
                    <h4 className="text-foreground text-base font-medium">
                      {ui("planMessage.nextSteps")}
                    </h4>
                    <p className="text-muted-foreground max-w-prose text-sm leading-relaxed">
                      {ui("planMessage.followPlan")}
                    </p>
                  </div>
                ) : null}
                <SeoPlanHandoff
                  message={message}
                  // The sheet's summary lists the top steps too: without them it names a plan and shows none of it.
                  compact={compact && !inSheet}
                  leadCountsSteps={Boolean(supportingLead)}
                  canEdit={model.data.availableActions.canEdit}
                  stepComparison={planComparison?.statusByIndex ?? null}
                  onOpenActions={handleOpenActions}
                  onInspectStep={(step, lever, trigger) => {
                    dialogTriggerRef.current = trigger;
                    jumpingToActionsRef.current = false;
                    setInspectedStepRef({ index: step.index, lever });
                  }}
                />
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
                              {". "}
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
                {/* Under the first steps: what the audit found and every focus area with its number of actions. */}
                {executiveSummary ? (
                  <div className="border-border mt-5 border-t pt-5 empty:hidden">
                    <SeoPlanWhy
                      part="focus"
                      message={message}
                      destinations={destinations}
                      actionsByLever={actionsByLever}
                      onOpenTab={handleOpenTab}
                      onOpenLever={handleOpenCategoryActions}
                    />
                  </div>
                ) : null}
              </div>
            </div>
          </div>
        </div>
      </div>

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
                if (lever) handleOpenCategoryActions(lever);
                else handleOpenActions();
              }
            : undefined
        }
      />
    </>
  );
}
