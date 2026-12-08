"use client";

import { seoIssueKey } from "@sokosumi/utils";
import { useTranslations } from "next-intl";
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
import { currentDiscoveryResult } from "./seo-audit-discovery";
import { contentPlanningIdeas } from "./seo-content-planning-model";
import { SeoExportMenu } from "./seo-export-menu";
import { seoActionsExport } from "./seo-export-model";
import { workspaceKeywordGroups } from "./seo-keyword-rows-model";
import { SeoMarkets } from "./seo-markets";
import { seoOverviewModel } from "./seo-overview-model";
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
import type { SeoActionSection } from "./seo-shared";
import { seoIssueScope } from "./seo-summary-model";
import {
  seoDismissedEvidence,
  seoWorklistEvidence,
} from "./seo-worklist-evidence";
import { useSelectedSeoPlan } from "./use-selected-seo-plan";
import { type SeoWorkspaceModel, seoActionKey } from "./use-seo-workspace";

export function SeoActions({
  model,
  openPage: _openPage,
  onOpenSiteHealth,
}: {
  model: SeoWorkspaceModel;
  /** @deprecated Site health moved to its own top-level tab; kept optional for standalone callers/tests. */
  openPage?: (pageId: string) => void;
  /** Switches to the top-level Site health tab and scrolls to the requested diagnostic anchor. */
  onOpenSiteHealth?: (target: SeoSiteHealthJumpTarget) => void;
}) {
  const t = useTranslations("App.Seo");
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

  const promotionPlaces = partitionPromotionPlaces(
    model.data.strategy,
    dismissals,
  );
  const hasPromotionTarget =
    promotionPlaces.active.length > 0 ||
    Boolean(model.data.strategy?.placesNotes?.length);

  // Explicit sub-tab selection wins; otherwise focus/action deep links open Fixes & actions,
  // and strategy deep links without an explicit section open Promotion when places exist.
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

  const sections: {
    id: SeoActionSection;
    label: string;
    count: number;
  }[] = [
    {
      id: "fixes",
      label: t("actions.sections.fixes"),
      count:
        (hasFirstWave && planMessage ? planMessage.steps.length : 0) +
        remainingActions.length +
        evidence.length +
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

  function handleOpenSiteHealth(target: SeoSiteHealthJumpTarget) {
    if (onOpenSiteHealth) {
      onOpenSiteHealth(target);
      return;
    }
    void model.setFilters?.({ tab: "health" });
  }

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
              onClick={() => selectSection(id)}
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
          onOpenSiteHealth={handleOpenSiteHealth}
        />
      ) : null}

      {activeSection === "promotion" ? (
        <div className="space-y-5">
          <SeoPromotionPlaces model={model} />
          <SeoMarkets data={model.data} pageId={model.filters.pageId} />
        </div>
      ) : null}
    </div>
  );
}
