"use client";

import { seoIssueKey } from "@sokosumi/utils";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import {
  SEGMENTED_CONTROL_CLASS_NAME,
  SEGMENTED_CONTROL_ITEM_CLASS_NAME,
} from "@/components/ui/segmented-control-classes";
import { useSeoResultTranslations } from "@/i18n/use-seo-result-translations";
import { cn } from "@/lib/utils";
import {
  type SeoSiteHealthJumpTarget,
  seoCrawlActionItems,
  seoResearchActionItems,
} from "./seo-actions-queue-model";
import { SeoActionsUnified } from "./seo-actions-unified";
import { SeoArticleDates } from "./seo-article-dates";
import { seoArticleHistory } from "./seo-article-dates-model";
import { currentDiscoveryResult } from "./seo-audit-discovery";
import { SeoAuditResearch } from "./seo-audit-research";
import { contentPlanningIdeas } from "./seo-content-planning-model";
import { SeoExportMenu } from "./seo-export-menu";
import { seoActionsExport } from "./seo-export-model";
import { SeoIndexStatus } from "./seo-index-status";
import { workspaceKeywordGroups } from "./seo-keyword-rows-model";
import { SeoMarkets } from "./seo-markets";
import { seoOverviewModel } from "./seo-overview-model";
import { SeoPageDetails } from "./seo-page-details";
import { SeoPages } from "./seo-pages";
import {
  seoActionLever,
  seoEvidenceLever,
  seoPlanMessage,
  seoPlanStepLever,
  seoStepLeverMap,
} from "./seo-plan-message-model";
import {
  partitionPromotionPlaces,
  SeoPromotionPlaces,
} from "./seo-promotion-places";
import { seoReviewDismissals } from "./seo-review-dismissals";
import {
  seasonalIdeaTiming,
  useSeasonalClock,
} from "./seo-seasonal-ideas-model";
import { type SeoActionSection, SeoEmpty, SeoFoldSummary } from "./seo-shared";
import { SeoSiteCrawl } from "./seo-site-crawl";
import { seoSiteCrawlView } from "./seo-site-crawl-model";
import { SeoCrawlNextButton } from "./seo-site-crawl-next";
import { SeoSiteSpeed } from "./seo-site-speed";
import { seoSpeedOutsideTable } from "./seo-speed-model";
import { SeoStrategicPlanning } from "./seo-strategic-planning";
import { lastAuditResearch, seoIssueScope } from "./seo-summary-model";
import { SeoSummaryTiles } from "./seo-summary-tiles";
import {
  seoDismissedEvidence,
  seoWorklistEvidence,
} from "./seo-worklist-evidence";
import { useSelectedSeoPlan } from "./use-selected-seo-plan";
import { type SeoWorkspaceModel, seoActionKey } from "./use-seo-workspace";

export function SeoActions({
  model,
  openPage,
}: {
  model: SeoWorkspaceModel;
  /** Shows the Audit's checks of one of its pages, from a page the site crawl names. */
  openPage: (pageId: string) => void;
}) {
  const t = useTranslations("App.Seo");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const pendingHealthJumpRef = useRef<SeoSiteHealthJumpTarget | null>(null);
  const overview = seoOverviewModel(model.data);
  const selectedPlan = useSelectedSeoPlan(model);
  const planMessage = seoPlanMessage(
    model.data,
    selectedPlan.report,
    overview.actionSeverity,
  );
  const activeFocus = model.filters.focus;
  const stepLeverByActionKey = seoStepLeverMap(planMessage);
  const matchingFirstWaveSteps =
    activeFocus && planMessage
      ? planMessage.steps.filter(
          (step) => seoPlanStepLever(step.kind) === activeFocus,
        ).length +
        (model.data.availableActions.canEdit
          ? planMessage.dismissedSteps.filter(
              (step) => seoPlanStepLever(step.kind) === activeFocus,
            ).length
          : 0)
      : 0;
  const hasFirstWave = Boolean(
    planMessage &&
      (activeFocus
        ? matchingFirstWaveSteps > 0
        : planMessage.steps.length > 0 ||
          (model.data.availableActions.canEdit &&
            planMessage.dismissedSteps.length > 0)),
  );
  // Deduplicate actions already pinned inside First wave so each move lives in one place on the Actions tab.
  const unfilteredRemainingActions =
    planMessage &&
    (planMessage.steps.length > 0 ||
      (model.data.availableActions.canEdit &&
        planMessage.dismissedSteps.length > 0))
      ? overview.actions.filter(
          (action) => !planMessage.linkedActionKeys.has(seoActionKey(action)),
        )
      : overview.actions;
  const remainingActions = activeFocus
    ? unfilteredRemainingActions.filter(
        (action) =>
          seoActionLever(action, model.data.findings, stepLeverByActionKey) ===
          activeFocus,
      )
    : unfilteredRemainingActions;
  const result = useSeoResultTranslations("App.Seo");
  const searchLoaded = model.data.searchQueries !== null;
  // The recheck rule matters only once a Task exists for an action.
  const tracked = overview.actions.some((action) => Boolean(action.taskId));
  // "No recommended actions" above the strategy actions would say two things at once.
  const searchResult = currentDiscoveryResult(
    model.data,
    Boolean(model.filters.pageId || model.filters.scopeId),
  );
  const dismissals = model.reviewDismissals ?? seoReviewDismissals(model.data);
  const allEvidence = seoWorklistEvidence(
    model.data,
    searchResult,
    overview.actions,
    result,
    dismissals,
    { includePlaces: false },
  );
  const evidence = activeFocus
    ? allEvidence.filter((item) => seoEvidenceLever(item) === activeFocus)
    : allEvidence;
  const allDismissedEvidence = seoDismissedEvidence(
    model.data,
    searchResult,
    overview.actions,
    result,
    dismissals,
    { includePlaces: false },
  );
  // Actions already represented inside First wave's Dismissed fold stay there so they never appear twice.
  const dismissedFirstWaveActionKeys = new Set(
    hasFirstWave && planMessage && model.data.availableActions.canEdit
      ? planMessage.dismissedSteps.flatMap((step) =>
          step.review.kind === "action"
            ? [seoActionKey(step.review.action)]
            : [],
        )
      : [],
  );
  const unfilteredDismissedActions = overview.dismissedActions.filter(
    (action) => !dismissedFirstWaveActionKeys.has(seoActionKey(action)),
  );
  const dismissedActions = activeFocus
    ? unfilteredDismissedActions.filter(
        (action) =>
          seoActionLever(action, model.data.findings, stepLeverByActionKey) ===
          activeFocus,
      )
    : unfilteredDismissedActions;
  const dismissedEvidence = activeFocus
    ? allDismissedEvidence.filter(
        (item) => seoEvidenceLever(item) === activeFocus,
      )
    : allDismissedEvidence;
  const hasCheckDetails = Boolean(
    model.data.observations.length > 0 ||
      model.data.indexStatus?.pages.length ||
      model.data.indexTriage?.assessments.length,
  );
  const csv = (
    <SeoExportMenu
      name="actions"
      showTitle={evidence.length > 0}
      titleKey={evidence.length ? "planning.savedActions" : "actions.title"}
      workspace={model.data}
      table={(report) => seoActionsExport(overview.actions, report)}
    />
  );

  const keywordIdeas = workspaceKeywordGroups(model.data).ideas;
  const now = useSeasonalClock(Boolean(model.data.seasonalIdeas?.length));
  const activeSeasonalCount = (model.data.seasonalIdeas ?? []).filter(
    (item) => !seasonalIdeaTiming(item, now).passed,
  ).length;
  const contentPlansCount = contentPlanningIdeas(keywordIdeas).length;
  const { current: currentIssues, earlier: earlierIssues } = seoIssueScope(
    model.data,
    overview.issues,
  );
  const currentIssueIds = new Set(currentIssues.map(seoIssueKey));
  const isFindingDismissed = (
    finding: ReturnType<typeof seoOverviewModel>["issues"][number],
  ) =>
    finding.findingIds.every((id) =>
      dismissals.has({
        kind: "finding",
        observationId: finding.observationId,
        targetId: id,
      }),
    );
  const openUnplannedCount = overview.unplanned.filter(
    (finding) =>
      currentIssueIds.has(seoIssueKey(finding)) && !isFindingDismissed(finding),
  ).length;
  const openEarlierCount = earlierIssues.filter(
    (finding) => !isFindingDismissed(finding),
  ).length;
  const crawlActionItems = seoCrawlActionItems(model.data);
  const researchActionItems = seoResearchActionItems(
    model.data,
    searchResult?.discovery,
  );

  const articleHistory = seoArticleHistory(model.data);
  const hasArticleDates =
    articleHistory.groups.size > 0 || articleHistory.singles.length > 0;
  const auditResearch = lastAuditResearch(model.data);
  const fullObservation = model.data.observations.find(
    (row) => row.kind === "audit_full",
  );
  const extraSpeed = seoSpeedOutsideTable(
    fullObservation?.pageSpeed,
    model.data.siteSpeed?.observationId === fullObservation?.id
      ? model.data.siteSpeed
      : null,
  );
  const discoveryItems = searchResult?.discovery
    ? searchResult.discovery.actions.length +
      searchResult.discovery.changes.length
    : 0;
  const hasResearch = Boolean(
    auditResearch?.checklistBreakdown?.research?.length ||
      extraSpeed?.length ||
      model.data.siteEvidence ||
      discoveryItems > 0,
  );
  const hasBriefPriorities = Boolean(
    !model.filters.from &&
      !model.filters.to &&
      model.brief?.data?.priorities?.some(
        (priority) =>
          model.data.scope.pageIds.includes(priority.pageId) &&
          (!model.filters.pageId || priority.pageId === model.filters.pageId),
      ),
  );
  const hasAdvancedDiagnostics = Boolean(
    hasResearch || hasCheckDetails || hasArticleDates || hasBriefPriorities,
  );

  const promotionPlaces = partitionPromotionPlaces(
    model.data.strategy,
    dismissals,
  );
  const hasPromotionTarget =
    promotionPlaces.active.length > 0 ||
    Boolean(model.data.strategy?.placesNotes?.length);

  const activeSection: SeoActionSection = activeFocus
    ? "fixes"
    : model.shownAction || model.highlightedAction
      ? "fixes"
      : model.filters.actions
        ? model.filters.actions
        : model.shownStrategy === "strategy"
          ? hasPromotionTarget
            ? "promotion"
            : "fixes"
          : "fixes";

  const sections: { id: SeoActionSection; label: string; count: number }[] = [
    {
      id: "fixes",
      label: t("actions.sections.fixes"),
      count:
        (planMessage?.steps.length ?? 0) +
        unfilteredRemainingActions.length +
        allEvidence.length +
        openUnplannedCount +
        openEarlierCount +
        contentPlansCount +
        activeSeasonalCount +
        crawlActionItems.length +
        researchActionItems.length,
    },
    {
      id: "promotion",
      label: t("actions.sections.promotion"),
      count: promotionPlaces.active.length,
    },
    {
      id: "health",
      label: t("actions.sections.health"),
      count: model.data.pages.length,
    },
  ];

  function selectSection(id: SeoActionSection) {
    if (model.shownStrategy) model.setShownStrategy?.(false);
    if (model.shownAction) model.setShownAction?.(null);
    if (model.highlightedAction) model.setHighlightedAction?.(null);
    void model.setFilters?.({
      tab: "actions",
      actions: id,
      ...(id !== "fixes" && activeFocus ? { focus: null } : {}),
    });
  }

  function openSiteHealth(target: SeoSiteHealthJumpTarget) {
    pendingHealthJumpRef.current = target;
    if (target === "advanced") setAdvancedOpen(true);
    if (activeSection === "health") {
      const anchorId =
        target === "crawl"
          ? "seo-site-crawl"
          : target === "advanced"
            ? "seo-advanced-diagnostics"
            : "seo-site-speed";
      pendingHealthJumpRef.current = null;
      requestAnimationFrame(() => {
        document
          .getElementById(anchorId)
          ?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
      return;
    }
    selectSection("health");
  }

  function bindHealthAnchor(target: SeoSiteHealthJumpTarget) {
    return (node: HTMLElement | null) => {
      if (!node || pendingHealthJumpRef.current !== target) return;
      pendingHealthJumpRef.current = null;
      requestAnimationFrame(() => {
        node.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    };
  }

  const hasSiteSpeed = Boolean(
    model.data.siteSpeed &&
      (model.data.siteSpeed.rows.length > 0 ||
        model.data.siteSpeed.notChecked?.count),
  );
  const hasSiteCrawl = model.data.observations.some((row) =>
    Boolean(seoSiteCrawlView(row.siteCrawl)),
  );
  const [onlyPage] = model.data.pages;
  const hasPagesCard = !(
    model.data.pages.length === 1 &&
    model.data.scope.pageIds[0] === onlyPage.id &&
    onlyPage.relationship === "primary" &&
    (!onlyPage.label || onlyPage.label === onlyPage.url) &&
    !(model.data.scope.from || model.data.scope.to)
  );
  const hasHealthContent = Boolean(
    hasSiteSpeed ||
      hasSiteCrawl ||
      hasPagesCard ||
      overview.diagnostics.length > 0 ||
      hasAdvancedDiagnostics,
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <fieldset
          className={cn(
            SEGMENTED_CONTROL_CLASS_NAME,
            "scroll-edge-x min-w-0 overflow-x-auto max-sm:flex max-sm:w-full",
          )}
        >
          <legend className="sr-only">{t("actions.sections.label")}</legend>
          {sections.map(({ id, label, count }) => (
            <button
              key={id}
              type="button"
              aria-pressed={activeSection === id}
              data-state={activeSection === id ? "on" : "off"}
              className={cn(
                SEGMENTED_CONTROL_ITEM_CLASS_NAME,
                "flex-none max-sm:h-10 max-sm:gap-1 max-sm:px-2.5 sm:px-4",
              )}
              onClick={() => {
                pendingHealthJumpRef.current = null;
                selectSection(id);
              }}
            >
              <span>{label}</span>
              {count > 0 ? (
                <span
                  aria-hidden
                  className="text-muted-foreground text-xs tabular-nums"
                >
                  {count}
                </span>
              ) : null}
            </button>
          ))}
        </fieldset>
      </div>

      {activeSection === "fixes" ? (
        <SeoActionsUnified
          model={model}
          overview={overview}
          planMessage={planMessage}
          reportId={selectedPlan.report?.id}
          activeFocus={activeFocus}
          remainingActions={remainingActions}
          dismissedActions={dismissedActions}
          evidence={evidence}
          dismissedEvidence={dismissedEvidence}
          hasFirstWave={hasFirstWave}
          tracked={tracked}
          searchLoaded={searchLoaded}
          searchResult={searchResult}
          csv={csv}
          initialCategory={model.filters.actionsCategory}
          onOpenSiteHealth={openSiteHealth}
        />
      ) : null}

      {activeSection === "promotion" ? (
        <div className="space-y-5">
          <SeoPromotionPlaces model={model} />
          <SeoMarkets data={model.data} pageId={model.filters.pageId} />
        </div>
      ) : null}

      {activeSection === "health" ? (
        <div className="space-y-5">
          <div
            ref={bindHealthAnchor("speed")}
            id="seo-site-speed"
            className="scroll-mt-20 empty:hidden"
          >
            <SeoSiteSpeed workspace={model.data} />
          </div>
          <div
            ref={bindHealthAnchor("crawl")}
            id="seo-site-crawl"
            className="scroll-mt-20 empty:hidden"
          >
            <SeoSiteCrawl
              workspace={model.data}
              openPage={openPage}
              action={<SeoCrawlNextButton model={model} />}
            />
          </div>
          <SeoPages model={model} />
          <SeoPageDetails model={model} overview={overview} />
          {hasAdvancedDiagnostics ? (
            <details
              ref={bindHealthAnchor("advanced")}
              id="seo-advanced-diagnostics"
              data-testid="seo-advanced-diagnostics"
              open={advancedOpen}
              onToggle={(event) => setAdvancedOpen(event.currentTarget.open)}
              className={cn(HOLDER_ITEM_CLASS, "scroll-mt-20")}
            >
              <SeoFoldSummary className="min-h-12 justify-between gap-3 px-4 py-2.5 text-sm">
                <span className="min-w-0 space-y-0.5 text-start">
                  <span className="block font-semibold">
                    {t("actions.advanced.title")}
                  </span>
                  <span className="text-muted-foreground block text-xs font-normal">
                    {t("actions.advanced.description")}
                  </span>
                </span>
              </SeoFoldSummary>
              <div className="min-w-0 space-y-5 border-t p-3 sm:p-4">
                {hasResearch ? (
                  <SeoAuditResearch
                    workspace={model.data}
                    discovery={searchResult?.discovery}
                  />
                ) : null}
                {hasCheckDetails ? (
                  <div className="space-y-5">
                    <SeoSummaryTiles
                      workspace={model.data}
                      filters={model.filters}
                    />
                    <SeoIndexStatus workspace={model.data} />
                  </div>
                ) : null}
                <SeoArticleDates workspace={model.data} />
                <SeoStrategicPlanning model={model} prioritiesOnly />
              </div>
            </details>
          ) : null}
          {!hasHealthContent ? (
            <SeoEmpty
              title={t("actions.empty")}
              body={t(
                model.data.availableActions.canRequestAnalysis
                  ? "actions.emptyBody"
                  : "actions.emptyBodyOff",
              )}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
