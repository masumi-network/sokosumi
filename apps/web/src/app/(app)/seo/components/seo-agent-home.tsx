"use client";

import { Play, Radar, RefreshCw } from "lucide-react";
import { useFormatter, useLocale, useNow, useTranslations } from "next-intl";
import { type ReactNode, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
} from "@/components/ui/holder-surface";
import { useSeoAgentLeadFocusRecovery } from "@/hooks/effects/use-seo-agent-lead-focus-recovery";
import { useSeoAgentVerdictFocus } from "@/hooks/effects/use-seo-agent-verdict-focus";
import { cn } from "@/lib/utils";
import { SeoAgentFigures } from "./seo-agent-figures";
import { SeoAgentGraphics } from "./seo-agent-graphics";
import {
  type SeoAgentBrief,
  type SeoAgentStep,
  seoActionHeadline,
  seoAgentBrief,
} from "./seo-agent-model";
import { SeoAgentStatistics } from "./seo-agent-statistics";
import {
  SeoActionDialog,
  SeoActionStepRow,
  SeoActionsLinkRow,
  SeoStepRow,
} from "./seo-agent-steps";
import { currentDiscoveryResult } from "./seo-audit-discovery";
import { SeoInlineChat, useSeoChatIdentity } from "./seo-chat-panel";
import { SeoAgentOrb } from "./seo-chat-turn";
import { SeoDate } from "./seo-date";
import { SeoGettingStarted } from "./seo-getting-started";
import { SeoIntentMismatches } from "./seo-intent-mismatches";
import { SeoMarketOpportunityCard } from "./seo-markets";
import { SeoAutomation } from "./seo-monitors";
import { seoOverviewModel } from "./seo-overview-model";
import { seoRarelyShown } from "./seo-performance-model";
import { SeoPlanMessage } from "./seo-plan-message";
import { seoPlanMessage } from "./seo-plan-message-model";
import { SeoPlanPdfLink } from "./seo-plan-pdf-link";
import { SeoPropertyPerformance } from "./seo-property-performance";
import { SeoRecheck } from "./seo-recheck";
import { SeoReportPlan } from "./seo-report-plan";
import { SeoRunDiffBaseline, SeoRunDiffCard } from "./seo-run-diff-card";
import {
  seoLinkBaseline,
  seoRunDiffOf,
  seoRunDiffView,
} from "./seo-run-diff-model";
import { seoRunDays, seoRunsDateCheck, seoRunsRow } from "./seo-runs-model";
import { SeoCheckRunning, SeoSetupCard } from "./seo-setup";
import {
  seoCheckRunning,
  seoRunAction,
  seoRunningCheck,
  seoStarting,
} from "./seo-setup-model";
import { SEO_ROW_LIST_CLASS } from "./seo-shared";
import { savedSeoStatistics, seoSearchTraffic } from "./seo-statistics-model";
import { SeoStrategyLine } from "./seo-strategy";
import { lastRuleCheck, seoSummary } from "./seo-summary-model";
import { seoWorklistEvidence } from "./seo-worklist-evidence";
import { useSelectedSeoPlan } from "./use-selected-seo-plan";
import { useSeoAnalyticsLine } from "./use-seo-analytics-line";
import { type SeoWorkspaceModel, seoActionKey } from "./use-seo-workspace";

/** The SEO agent is the first thing on an Audit: what it knows and what it proposes. */
export function SeoAgentHome({
  model,
  githubSuggestion,
}: {
  model: SeoWorkspaceModel;
  /** The GitHub connection suggestion, directly over the Analytics notice. */
  githubSuggestion?: ReactNode;
}) {
  const [now] = useState(() => new Date());
  const brief = seoAgentBrief(model.data, now);
  // Upkeep lives outside the keyed panel, so a session that finishes loading does not restart it.
  const statisticsSync = model.statisticsSync;
  // Keyed by viewer and Audit, so a changed account starts with its own view state.
  const identity = useSeoChatIdentity(model);
  return (
    <SeoAgentPanel
      key={identity}
      model={model}
      brief={brief}
      statisticsSync={statisticsSync}
      githubSuggestion={githubSuggestion}
    />
  );
}

function SeoAgentPanel({
  model,
  brief,
  statisticsSync,
  githubSuggestion,
}: {
  model: SeoWorkspaceModel;
  brief: SeoAgentBrief;
  statisticsSync: SeoWorkspaceModel["statisticsSync"];
  githubSuggestion?: ReactNode;
}) {
  const t = useTranslations("App.Seo");
  // A missing snapshot for this selection says nothing about either Google account.
  const showConnections =
    !model.setup && model.data.availableActions.canSyncMetrics;
  const analyticsLine = useSeoAnalyticsLine(model, showConnections);
  const locale = useLocale();
  const format = useFormatter();
  // "No issues" holds only for the newest check, and only if it measured something.
  const lastCheckMeasured = (brief.lastCheck?.checked ?? 0) > 0;
  // The written plan and the verdict card both show one: the plan takes the place of the card. A first read of
  // the selected pages' links has no comparison: it shows the counts the next comparable check changes.
  const runDiffFold = (id: string | undefined) => {
    const diff = seoRunDiffOf(model.data, id);
    // The card draws nothing for a check it cannot compare with no earlier plan: no element, so no wrapper rule either.
    if (diff)
      return seoRunDiffView(diff).kind === "notComparable" &&
        !diff.previousPlan ? null : (
        <SeoRunDiffCard diff={diff} />
      );
    const links = seoLinkBaseline(model.data, id);
    return links ? <SeoRunDiffBaseline links={links} /> : null;
  };
  const check = lastRuleCheck(model.data);
  const selectedPlan = useSelectedSeoPlan(model);
  const runsShown = seoRunsDateCheck(
    model.data,
    model.filters,
    check?.id ?? null,
  );
  // Match Search Console property totals to the selected report's own source Task so historical reports never show newer totals.
  const auditSourceTaskId =
    selectedPlan.report?.sourceTaskId ?? check?.sourceTaskId;
  const auditReport =
    !model.filters.pageId &&
    !model.filters.scopeId &&
    !model.filters.from &&
    auditSourceTaskId
      ? model.data.auditSearchConsole?.find(
          (row) => row.taskId === auditSourceTaskId && row.propertyTotals,
        )
      : undefined;
  const traffic = auditReport ? null : seoSearchTraffic(model.data.metrics);
  // The plan's row of figures keeps its clicks figure: the audit's own Search Console window, when it has one.
  const auditTotals = auditReport?.propertyTotals;
  const figureTraffic =
    auditReport &&
    auditTotals?.clicks != null &&
    auditTotals.impressions != null
      ? {
          clicks: auditTotals.clicks,
          impressions: auditTotals.impressions,
          period: {
            from: new Date(auditReport.from).toISOString().slice(0, 10),
            to: new Date(auditReport.to).toISOString().slice(0, 10),
          },
        }
      : traffic;
  const rarelyShown = Boolean(
    traffic && seoRarelyShown(traffic.impressions, traffic.period),
  );
  // Before the first check the setup card leads; a filtered view has its own empty state.
  const setup = model.setup;
  const checkRunning = seoCheckRunning(model.data);
  const inFlight = seoRunningCheck(model.data);
  const checkQueued = inFlight?.status === "requested";
  const clock = useNow({ updateInterval: checkQueued ? 60_000 : undefined });
  // A check that ran during this visit: its end is news for a screen reader.
  const [checkSeen, setCheckSeen] = useState(checkRunning);
  if (checkRunning && !checkSeen) setCheckSeen(true);
  // The button that started the check leaves with the setup card. Focus that
  // fell to the page moves to the result; focus anywhere else is left alone.
  const verdict = useRef<HTMLHeadingElement>(null);
  useSeoAgentVerdictFocus(verdict, checkSeen, checkRunning);
  // The action whose card is open in the dialog. It is read from the data, so a Task for it shows in the card.
  const [dialogKey, setDialogKey] = useState<string | null>(null);
  const dialogRow = useRef<HTMLButtonElement | null>(null);
  const dialogAction = dialogKey
    ? model.data.actions.find((action) => seoActionKey(action) === dialogKey)
    : undefined;
  // An action that leaves the data closes its dialog for good: a later refetch that brings it back opens nothing.
  if (dialogKey && !dialogAction) setDialogKey(null);
  const openAction = (
    action: Parameters<typeof seoActionKey>[0],
    button: HTMLButtonElement,
  ) => {
    dialogRow.current = button;
    setDialogKey(seoActionKey(action));
  };
  // Until the first check has a result, the setup card is the one thing to do: no step shows with it. A failed
  // sync has its alert and Retry in the verdict card, so the refresh step would say it twice.
  const { actionSeverity, actions } = seoOverviewModel(model.data);
  // The plan the SEO worker wrote for the report in view (including historical reports that carry a written
  // auditPlan). Only reports without a written auditPlan fall back to the legacy plan block and verdict card.
  const message = setup
    ? null
    : seoPlanMessage(model.data, selectedPlan.report, actionSeverity);
  const { days: runTimelineDays } = seoRunDays(model.data, model.filters);
  const timelineShowsRunning = seoRunsRow(runTimelineDays, checkRunning);
  const steps = setup
    ? []
    : brief.steps.filter(
        (step) =>
          !(
            step.kind === "action" &&
            // The written plan names its actions and counts the rest.
            (message || selectedPlan.actionKeys.has(seoActionKey(step.action)))
          ) &&
          // The unified Strategy brief already summarizes and links all strategy recommendations.
          !(message && step.kind === "strategy") &&
          step.kind !== "connect" &&
          !(step.kind === "refresh" && statisticsSync.state === "failed"),
      );
  // The first proposal with its own button is the lead step. An action shows as a row with its finding and its
  // tinted draft button; any other step carries the one brand fill of the tab (owner, after pass 59). The run
  // keeps the secondary look. A refresh step has no button of its own: its retry is in the verdict card.
  const { canEdit, canRequestAnalysis } = model.data.availableActions;
  const primary = setup?.next
    ? -1
    : steps.findIndex((step) =>
        step.kind === "competitors"
          ? canEdit && (canRequestAnalysis || !step.available)
          : step.kind === "strategy" || step.kind === "refresh"
            ? false
            : step.kind !== "action" || (canEdit && !step.action.taskId),
      );
  // The lead step opens the list of steps in the verdict card. With a written plan there is no verdict card.
  const lead = message || primary === -1 ? undefined : steps[primary];
  const hasInteractiveStep = steps.some((step) =>
    step.kind === "refresh"
      ? false
      : step.kind === "competitors"
        ? canEdit && (canRequestAnalysis || !step.available)
        : true,
  );
  // A viewer who cannot edit has no lead step, yet the rows still belong under the headline that counts them.
  const stepsInCard =
    lead !== undefined || (!canEdit && !setup && !message && steps.length > 0);
  // A Task for the lead action takes it out of the card, and its button with it. Focus that fell to the
  // page moves to the verdict, where the next first step now stands.
  const leadKey = lead
    ? lead.kind === "action"
      ? lead.action.id
      : lead.kind
    : null;
  // Only focus that was in the list of steps counts: a page nobody has entered also has its focus on the body.
  const leadFocused = useSeoAgentLeadFocusRecovery(verdict, leadKey);
  const periodId = useId();
  const numbers = seoSummary(model.data);
  // The headline counts the rows of the list under it: an issue count beside more rows would not add up.
  const headline = seoActionHeadline(steps, actionSeverity);
  const headlineSplit = headline.parts.length
    ? `: ${format.list(
        headline.parts.map((part) =>
          t("summary.severityCount", {
            count: part.count,
            severity: part.severity,
          }),
        ),
      )}`
    : "";
  // The headline carries the severities, so the Agent tab needs no issues tile.
  const severitySplit = numbers.issues?.parts.length
    ? `: ${format.list(
        numbers.issues.parts.map((part) =>
          t("summary.severityCount", {
            count: part.count,
            severity: part.severity,
          }),
        ),
      )}`
    : "";
  // With no fix row, the issues the check found lead: no row under the headline fixes them.
  const headlineLead = headline.fixes
    ? `${t("agent.verdict.actions", { count: headline.fixes })}${headlineSplit}`
    : brief.issues
      ? `${t("agent.verdict.issuesFound", { count: brief.issues })}${severitySplit}`
      : null;
  const headlineText = headline.suggestions
    ? headlineLead
      ? t("agent.verdict.andSuggestions", {
          lead: headlineLead,
          count: headline.suggestions,
        })
      : t("agent.verdict.waiting", { count: headline.suggestions })
    : headlineLead;
  const evidence = seoWorklistEvidence(
    model.data,
    currentDiscoveryResult(
      model.data,
      Boolean(model.filters.pageId || model.filters.scopeId),
    ),
    actions,
    t,
    model.reviewDismissals,
  ).filter((item) => !item.strategy && !item.place);
  const stepItem = (step: SeoAgentStep, index: number) =>
    step.kind === "action" ? (
      <SeoActionStepRow
        key={`${step.action.observationId}:${step.action.id}`}
        action={step.action}
        severity={actionSeverity(step.action)}
        model={model}
        lead={index === primary}
        onOpen={(row) => {
          dialogRow.current = row;
          setDialogKey(seoActionKey(step.action));
        }}
      />
    ) : step.kind === "strategy" ? (
      <SeoActionsLinkRow
        key={step.places ? "places" : "strategy"}
        model={model}
        places={step.places}
      >
        {t("agent.steps.strategy", {
          count: step.count,
          places: step.places ? "yes" : "no",
        })}
      </SeoActionsLinkRow>
    ) : (
      <SeoStepRow
        key={`${step.kind}:${"provider" in step ? step.provider : ""}`}
        step={step}
        model={model}
        first={index === primary}
        flush={index === primary}
      />
    );
  const trafficLine = traffic
    ? t("agent.traffic", {
        impressions: traffic.impressions,
        clicks: traffic.clicks,
        // Every Search Console read is filtered to the Audit's pages.
        pages: model.data.scope.pageIds.length,
      })
    : null;
  // The search numbers are the headline where nothing else can be: no result, and no check to run.
  const trafficLead =
    Boolean(trafficLine) &&
    !canRequestAnalysis &&
    !brief.lastCheck &&
    !brief.issues &&
    !brief.fixes &&
    !brief.opportunities;
  // No check has saved a result in this view, and the reader can run one.
  const firstCheck =
    !brief.lastCheck &&
    !brief.ruleCheckOutsideSelection &&
    !seoRunAction(model.data) &&
    !model.waitingForGoogle &&
    canRequestAnalysis &&
    !model.filters.from &&
    !model.filters.to;
  // With saved figures in view a read brings new ones: it refreshes, and the saved figures stay until it ends.
  const refreshing = savedSeoStatistics(model.data.metrics)
    ? t("agent.refreshingAgain")
    : t("agent.refreshing");
  const upkeep =
    statisticsSync.state === "loading" ? (
      <p role="status" className="text-muted-foreground text-sm">
        {refreshing}
      </p>
    ) : statisticsSync.state === "failed" ? (
      <div role="alert" className="space-y-2 text-sm">
        <p className="text-destructive">{t("agent.refreshFailed")}</p>
        <Button size="sm" variant="outline" onClick={statisticsSync.retry}>
          {t("retry")}
        </Button>
      </div>
    ) : null;
  // Core omits cross-page strategy in page views. Keep the same chat and use only the scoped evidence.
  const pageChat = Boolean(model.filters.pageId && model.data.auditId);
  const plan = (
    <SeoReportPlan selected={selectedPlan} model={model} onOpen={openAction} />
  );
  const status = (
    <>
      {!timelineShowsRunning || !pageChat ? (
        <SeoCheckRunning workspace={model.data} />
      ) : null}
      {upkeep}
    </>
  );
  const card = !setup && !message && (
    <div className={cn(HOLDER_ITEM_CLASS, "content-rise space-y-2 p-4")}>
      <h3
        lang={locale}
        ref={verdict}
        tabIndex={-1}
        className="focus-visible:outline-ring rounded-sm text-lg font-semibold text-balance focus-visible:outline-2"
        data-testid="seo-agent-verdict"
        // The search numbers alone name no period; the line under them does.
        aria-describedby={trafficLead ? periodId : undefined}
      >
        {headlineText
          ? headlineText
          : brief.fixes
            ? t("agent.verdict.fixes", { count: brief.fixes })
            : brief.opportunities
              ? t("agent.verdict.waiting", {
                  count: brief.opportunities,
                })
              : brief.earlierIssues
                ? t("overview.earlierFindings", {
                    count: brief.earlierIssues,
                  })
                : brief.checkClear && lastCheckMeasured
                  ? rarelyShown
                    ? t("agent.verdict.clearRarelyShown", {
                        pages: brief.lastCheck?.pages ?? 1,
                      })
                    : t("agent.verdict.clear")
                  : brief.lastCheck
                    ? t("actions.checksIncomplete")
                    : brief.ruleCheckOutsideSelection
                      ? t("agent.verdict.noPageCheckInView")
                      : // No call to run a check where no check can run: lead with what is known.
                        canRequestAnalysis
                        ? t("agent.verdict.noCheck")
                        : trafficLead
                          ? trafficLine
                          : t("agent.verdict.noCheckOff")}
      </h3>
      {/* The runs row over the tabs names the day of the check in view. */}
      {brief.lastCheck && !runsShown ? (
        <p lang={locale} className="text-muted-foreground text-sm">
          {t("agent.lastCheckOn")} <SeoDate day value={brief.lastCheck.at} />
        </p>
      ) : null}
      {runDiffFold(brief.lastCheck?.id)}
      <SeoStrategyLine strategy={model.data.strategy} />
      {auditReport && <SeoPropertyPerformance evidence={auditReport} />}
      <SeoAgentFigures
        model={model}
        traffic={traffic}
        periodId={periodId}
        trafficLead={trafficLead}
        layout={pageChat ? "tiles" : undefined}
      />
      {firstCheck ? (
        // A narrowed view has no setup card, so the first check starts
        // here. A check in flight does not hold back another.
        <Button
          size="sm"
          variant="outline"
          onClick={() => model.setDialog("analysis")}
        >
          <Play />
          {t("runAnalysis")}
        </Button>
      ) : null}
      {!pageChat && status}
      {stepsInCard ? (
        // The verdict and its steps are one card: the headline says what is wrong, and every step follows
        // it in one list. The first step leads, with its button.
        <ul
          role="list"
          aria-label={t("agent.nextTitle")}
          className={cn(
            SEO_ROW_LIST_CLASS,
            "-mx-4 -mb-4 rounded-none rounded-b-lg border-0 border-t bg-transparent [&>li:first-child]:rounded-t-none [&>li:first-child>button]:rounded-t-none",
          )}
          onFocus={() => {
            leadFocused.current = true;
          }}
          onBlur={(event) => {
            // Focus that moved on, or went to the page by a click, has left. Focus whose element is gone,
            // or whose window lost focus, still counts as in the list.
            if (
              event.relatedTarget ||
              (document.hasFocus() && event.target.isConnected)
            )
              leadFocused.current = false;
          }}
        >
          {lead ? stepItem(lead, primary) : null}
          {steps.map((step, index) =>
            index === primary ? null : stepItem(step, index),
          )}
        </ul>
      ) : null}
    </div>
  );
  return (
    <div className="min-w-0 space-y-3">
      {/* The two connection notices stand together, on one surface and one text edge: GitHub, then Analytics. */}
      {githubSuggestion}
      {/* Keep Analytics in one place at every width so an approval in flight survives dismissal. */}
      {showConnections ? (
        <SeoAgentStatistics model={model} line={analyticsLine} />
      ) : null}
      <section
        aria-labelledby="seo-agent-title"
        className={cn(HOLDER_CLASS, "min-w-0 space-y-3")}
      >
        {/* The tab says "Agent": the name is for the landmark only. */}
        <h2 id="seo-agent-title" className="sr-only">
          {t("agent.title")}
        </h2>
        {/* Present before a check starts, so its start and end are announced. */}
        <p role="status" className="sr-only">
          {inFlight?.needsAttention
            ? t("setup.checkAttentionBadge")
            : checkQueued
              ? t(
                  seoStarting(inFlight, clock)
                    ? "analysis.starting"
                    : "runs.queued",
                )
              : checkRunning
                ? t("setup.checkRunningBadge")
                : checkSeen
                  ? t("setup.checkEnded")
                  : ""}
        </p>
        {!setup && (
          <SeoRecheck
            workspace={model.data}
            observationId={
              selectedPlan.selectedId ??
              brief.lastCheck?.id ??
              selectedPlan.report?.id
            }
          />
        )}
        {/* Keep the pending approval above the plan. How the pages do in search is a section of the plan. */}
        {setup ? null : message ? (
          <SeoPlanMessage
            selected={selectedPlan}
            model={model}
            message={message}
            titleRef={verdict}
            // In the chat the plan is a short summary: its search numbers are one row of figures, each opening
            // the tab that holds the full view. The test diff stays under View details of the checks card.
            searchFigures={
              <SeoAgentFigures
                model={model}
                traffic={figureTraffic}
                propertyTotal={Boolean(auditReport)}
                periodId={periodId}
                trafficLead={false}
                layout="tiles"
              />
            }
            pdf={
              selectedPlan.report?.sourceTaskId ? (
                <SeoPlanPdfLink
                  key={selectedPlan.report.id}
                  model={model}
                  taskId={selectedPlan.report.sourceTaskId}
                  observedAt={selectedPlan.report.observedAt}
                />
              ) : null
            }
            status={
              <>
                {!timelineShowsRunning ? (
                  <SeoCheckRunning workspace={model.data} />
                ) : null}
                {upkeep}
              </>
            }
          />
        ) : pageChat ? (
          <div data-testid="seo-plan-inline-chat">
            <SeoInlineChat
              model={model}
              messages={[
                {
                  key: selectedPlan.report?.id ?? model.filters.pageId!,
                  at: selectedPlan.report?.observedAt,
                  selected: true,
                  node: (
                    <div className="space-y-1.5">
                      <p className="text-muted-foreground flex items-center gap-2 px-1 text-xs font-medium sm:ps-12">
                        <SeoAgentOrb
                          interactive={false}
                          className="size-5 sm:hidden"
                        />
                        {t("planMessage.authorName")}
                      </p>
                      <div className="flex items-start gap-3.5 sm:pe-24">
                        <SeoAgentOrb className="mt-1 hidden size-8 sm:block" />
                        <div className="min-w-0 flex-1 space-y-3">
                          {plan}
                          {card}
                          <SeoIntentMismatches workspace={model.data} />
                          <SeoAgentGraphics model={model} />
                        </div>
                      </div>
                    </div>
                  ),
                },
              ]}
              footer={status}
            />
          </div>
        ) : (
          <>
            {plan}
            {card}
            <SeoIntentMismatches workspace={model.data} />
          </>
        )}
        {/* Under a written plan, in its column. */}
        {message ? (
          <SeoIntentMismatches
            workspace={model.data}
            className="sm:ps-12 sm:pe-12 lg:pe-20"
          />
        ) : null}
        {setup ? (
          <SeoSetupCard model={model} setup={setup} />
        ) : (
          <SeoMarketOpportunityCard model={model} />
        )}
        {/* With a written plan the picture sits above it; the verdict card keeps its own below. */}
        {!setup && !message && !pageChat ? (
          <SeoAgentGraphics model={model} />
        ) : null}
        {/* The setup card has no line for upkeep, so it sits under the card. */}
        {setup && upkeep ? <div className="px-2">{upkeep}</div> : null}
        {!setup && !model.data.observations.length ? (
          <SeoGettingStarted model={model} />
        ) : null}
        {/* With a first step, every step is in the verdict card. Without one, the list shows open under the
          verdict card. A viewer who cannot edit keeps the steps in the card (stepsInCard). */}
        {stepsInCard || (setup && !steps.length) ? null : steps.length ? (
          message ? (
            hasInteractiveStep ? (
              <div className="sm:ps-12 sm:pe-12 lg:pe-20">
                <div className={HOLDER_ITEM_CLASS}>
                  <h3
                    lang={locale}
                    className="border-border text-muted-foreground border-b px-4 py-2 text-xs font-medium"
                  >
                    {t("agent.nextTitle")}
                  </h3>
                  <ul
                    role="list"
                    aria-label={t("agent.nextTitle")}
                    className="divide-border divide-y [&>li]:rounded-none [&>li]:border-0 [&>li]:bg-transparent [&>li]:px-4 [&>li]:py-3 [&>li]:shadow-none [&>li>button]:rounded-none [&>li>button]:border-0 [&>li:last-child]:rounded-b-lg [&>li:last-child>button]:rounded-b-lg [&>li:focus-within]:relative [&>li:focus-within]:z-10"
                  >
                    {steps.map((step, index) => stepItem(step, index))}
                  </ul>
                </div>
              </div>
            ) : (
              <ul
                role="list"
                aria-label={t("agent.nextTitle")}
                className="space-y-1.5 sm:ps-12 sm:pe-12 lg:pe-20"
              >
                {steps.map((step) => {
                  const Icon = step.kind === "refresh" ? RefreshCw : Radar;
                  const text =
                    step.kind === "refresh"
                      ? t(`agent.steps.refresh.${step.reason}`)
                      : step.kind === "competitors"
                        ? t(
                            step.available
                              ? "agent.steps.competitors.available"
                              : "agent.steps.competitors.unavailable",
                          )
                        : null;
                  if (!text) return null;
                  return (
                    <li
                      key={`${step.kind}:${"reason" in step ? step.reason : ""}`}
                      className="text-muted-foreground flex items-center gap-2 px-1 text-xs"
                    >
                      <Icon aria-hidden className="size-3.5 shrink-0" />
                      <span>{text}</span>
                    </li>
                  );
                })}
              </ul>
            )
          ) : (
            <div className="space-y-2">
              {/* The verdict names the issues its steps fix. A written plan has no verdict, so the list has its title. */}
              {headlineText ? null : (
                <h3 lang={locale} className="px-2 text-sm font-semibold">
                  {t("agent.nextTitle")}
                </h3>
              )}
              <ul
                role="list"
                aria-label={t("agent.nextTitle")}
                className={SEO_ROW_LIST_CLASS}
              >
                {steps.map((step, index) => stepItem(step, index))}
              </ul>
            </div>
          )
        ) : message ||
          selectedPlan.plan ||
          (showConnections &&
            (!analyticsLine.hidden || analyticsLine.analytics !== "unknown")) ||
          statisticsSync.state === "failed" ||
          evidence.length ? null : (
          // The Analytics line, a sync that runs or failed, each still ask for something: "nothing is waiting"
          // would be wrong. Only a hidden line with no cause to name asks for nothing.
          <p
            lang={locale}
            className="text-muted-foreground max-w-prose px-2 text-sm"
          >
            {t("agent.nothingNext")}
          </p>
        )}
        {!setup && !message && evidence.length > 0 && (
          <Button size="sm" variant="outline" onClick={model.showActions}>
            {t("agent.reviewEvidence", { count: evidence.length })}
          </Button>
        )}
        <SeoAutomation model={model} />
        <SeoActionDialog
          action={dialogAction}
          severity={dialogAction ? actionSeverity(dialogAction) : null}
          model={model}
          onClose={() => setDialogKey(null)}
          onCloseAutoFocus={(event) => {
            // Focus goes back to the row; a row that left with its Task gives it to the verdict.
            event.preventDefault();
            const row = dialogRow.current;
            (row?.isConnected ? row : verdict.current)?.focus();
          }}
        />
      </section>
    </div>
  );
}
