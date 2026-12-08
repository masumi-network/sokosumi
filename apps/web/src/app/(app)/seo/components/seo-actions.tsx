"use client";

import { Play, Plug, Plus, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import {
  SEGMENTED_CONTROL_CLASS_NAME,
  SEGMENTED_CONTROL_ITEM_CLASS_NAME,
} from "@/components/ui/segmented-control-classes";
import { useSeoResultTranslations } from "@/i18n/use-seo-result-translations";
import { cn } from "@/lib/utils";
import { SeoActionWorklist } from "./seo-action-worklist";
import { SeoArticleDates } from "./seo-article-dates";
import { seoArticleHistory } from "./seo-article-dates-model";
import {
  currentDiscoveryResult,
  SeoCurrentDiscoveryActions,
} from "./seo-audit-discovery";
import { SeoAuditResearch } from "./seo-audit-research";
import { SeoContentPlanning } from "./seo-content-planning";
import { contentPlanningIdeas } from "./seo-content-planning-model";
import { SeoExportMenu } from "./seo-export-menu";
import { seoActionsExport } from "./seo-export-model";
import { SeoIndexStatus } from "./seo-index-status";
import { workspaceKeywordGroups } from "./seo-keyword-rows-model";
import { seoOverviewModel } from "./seo-overview-model";
import { SeoPageDetails } from "./seo-page-details";
import { SeoPlanFirstWave } from "./seo-plan-first-wave";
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
import { SeoSeasonalIdeas } from "./seo-seasonal-ideas";
import {
  seasonalIdeaTiming,
  useSeasonalClock,
} from "./seo-seasonal-ideas-model";
import {
  type SeoActionSection,
  SeoEmpty,
  SeoFoldSummary,
  SeoSection,
} from "./seo-shared";
import { SeoSiteCrawl } from "./seo-site-crawl";
import { seoSiteCrawlView } from "./seo-site-crawl-model";
import { SeoCrawlNextButton } from "./seo-site-crawl-next";
import { SeoStrategicPlanning } from "./seo-strategic-planning";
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
  const hasWorklistActions = remainingActions.length > 0 || evidence.length > 0;
  // Dismissed actions and recommendations keep their fold under an empty list: nothing shows as lost.
  const hasDismissed =
    dismissedActions.length > 0 || dismissedEvidence.length > 0;
  const csv = (
    <SeoExportMenu
      name="actions"
      showTitle={evidence.length > 0}
      titleKey={evidence.length ? "planning.savedActions" : "actions.title"}
      workspace={model.data}
      table={(report) => seoActionsExport(overview.actions, report)}
    />
  );
  const research = (
    <SeoAuditResearch
      workspace={model.data}
      discovery={searchResult?.discovery}
    />
  );
  const keywordIdeas = workspaceKeywordGroups(model.data).ideas;
  const now = useSeasonalClock(Boolean(model.data.seasonalIdeas?.length));
  const activeSeasonalCount = (model.data.seasonalIdeas ?? []).filter(
    (item) => !seasonalIdeaTiming(item, now).passed,
  ).length;
  const contentPlansCount = contentPlanningIdeas(keywordIdeas).length;
  const hasContentMoves =
    contentPlansCount > 0 || Boolean(model.data.seasonalIdeas?.length);
  const articleHistory = seoArticleHistory(model.data);
  const hasArticleDates =
    articleHistory.groups.size > 0 || articleHistory.singles.length > 0;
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
        allEvidence.length,
    },
    {
      id: "content",
      label: t("actions.sections.content"),
      count: contentPlansCount + activeSeasonalCount,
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

  const showWorklistSection =
    !hasFirstWave || hasWorklistActions || hasDismissed;
  const hasHealthContent = Boolean(
    hasCheckDetails ||
      overview.diagnostics.length > 0 ||
      model.data.observations.some((row) =>
        Boolean(seoSiteCrawlView(row.siteCrawl)),
      ) ||
      model.data.siteEvidence ||
      model.data.strategy ||
      model.brief?.data?.priorities?.length ||
      searchResult?.discovery,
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
        <div className="space-y-5">
          {activeFocus ? (
            <div
              data-testid="seo-actions-focus-filter"
              className="bg-senary border-border flex flex-wrap items-center justify-between gap-2 rounded-xl border px-4 py-2.5 text-xs"
            >
              <span className="text-foreground font-medium">
                {t("actions.focusFilter.active", {
                  lever: t(`planMessage.levers.${activeFocus}`),
                })}
              </span>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => void model.setFilters?.({ focus: null })}
                className="h-7 px-2 text-xs max-sm:min-h-11"
              >
                <X aria-hidden className="size-3.5" />
                {t("actions.focusFilter.clear")}
              </Button>
            </div>
          ) : null}
          {hasFirstWave && planMessage ? (
            <SeoPlanFirstWave
              model={model}
              message={planMessage}
              reportId={selectedPlan.report?.id}
              focusLever={activeFocus}
              actions={
                !showWorklistSection && overview.actions.length
                  ? csv
                  : undefined
              }
            />
          ) : null}
          {!showWorklistSection && model.shownAction ? (
            <SeoActionWorklist
              actions={[]}
              dialogActions={overview.actions}
              dismissed={dismissedActions}
              severity={overview.actionSeverity}
              model={model}
            />
          ) : null}
          {showWorklistSection ? (
            <SeoSection
              title={
                hasFirstWave ? t("actions.otherTitle") : t("actions.listTitle")
              }
              description={tracked ? t("actions.help") : undefined}
              // The export stands on the title line, so the list starts with its rows.
              actions={overview.actions.length ? csv : undefined}
              // An empty list says its state in its own title, so the section title would say it twice.
              // An empty list with strategy actions under it returns early above, with the strategy title.
              titleHidden={!hasWorklistActions && !hasDismissed}
            >
              {hasWorklistActions ||
              hasDismissed ||
              Boolean(model.shownAction) ? (
                <SeoActionWorklist
                  actions={remainingActions}
                  dialogActions={overview.actions}
                  dismissed={dismissedActions}
                  dismissedEvidence={dismissedEvidence}
                  evidence={evidence}
                  isExperiment={overview.isExperiment}
                  severity={overview.actionSeverity}
                  model={model}
                />
              ) : activeFocus ? (
                <SeoEmpty
                  title={t("actions.focusFilter.emptyTitle", {
                    lever: t(`planMessage.levers.${activeFocus}`),
                  })}
                  body={t("actions.focusFilter.emptyBody")}
                >
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => void model.setFilters?.({ focus: null })}
                  >
                    {t("actions.focusFilter.showAll")}
                  </Button>
                </SeoEmpty>
              ) : hasFirstWave ? null : (
                <SeoEmpty
                  title={t(
                    overview.emptyState === "no_fixes"
                      ? "actions.noFixes"
                      : overview.emptyState === "incomplete"
                        ? "actions.checksIncomplete"
                        : overview.emptyState === "issues"
                          ? "actions.unplannedIssues"
                          : "actions.empty",
                  )}
                  body={t(
                    overview.emptyState === "incomplete"
                      ? "actions.checksIncompleteBody"
                      : overview.emptyState === "issues"
                        ? "actions.unplannedIssuesBody"
                        : overview.emptyState !== "no_fixes"
                          ? model.data.availableActions.canRequestAnalysis
                            ? "actions.emptyBody"
                            : "actions.emptyBodyOff"
                          : searchLoaded
                            ? "actions.noOpportunitiesBody"
                            : "actions.noFixesBody",
                  )}
                >
                  {/* The header already offers "Ask the SEO agent"; the empty state offers the next concrete step. */}
                  {overview.emptyState ===
                  "issues" ? null : overview.emptyState === "no_fixes" &&
                    searchLoaded &&
                    model.data.availableActions.canEdit ? (
                    <Button
                      variant="outline"
                      onClick={() => model.setDialog("page")}
                    >
                      <Plus />
                      {t("addPage")}
                    </Button>
                  ) : model.data.availableActions.canSyncMetrics &&
                    overview.emptyState !== "no_checks" ? (
                    <Button
                      variant="outline"
                      onClick={() => model.setDialog("statistics")}
                    >
                      <Plug />
                      {t("overview.manageConnections")}
                    </Button>
                  ) : model.data.availableActions.canRequestAnalysis ? (
                    <Button
                      variant="outline"
                      onClick={() => model.setDialog("analysis")}
                    >
                      <Play />
                      {t("runAnalysis")}
                    </Button>
                  ) : null}
                </SeoEmpty>
              )}
            </SeoSection>
          ) : null}
          {!activeFocus ? (
            <SeoCurrentDiscoveryActions
              workspace={model.data}
              result={searchResult}
            />
          ) : null}
        </div>
      ) : null}

      {activeSection === "content" ? (
        <div className="space-y-5">
          {hasContentMoves ? (
            <div id="seo-content-moves" className="scroll-mt-20">
              <SeoSection
                title={t("actions.contentMovesTitle")}
                description={t("actions.contentMovesDescription")}
              >
                <SeoContentPlanning groups={keywordIdeas} model={model} />
                <SeoSeasonalIdeas model={model} embedded />
              </SeoSection>
            </div>
          ) : null}
          <SeoArticleDates workspace={model.data} />
          {!hasContentMoves && !hasArticleDates ? (
            <SeoSection
              title={t("actions.contentMovesTitle")}
              description={t("actions.contentMovesDescription")}
            >
              <SeoEmpty
                title={t("actions.empty")}
                body={t(
                  model.data.availableActions.canRequestAnalysis
                    ? "actions.emptyBody"
                    : "actions.emptyBodyOff",
                )}
              />
            </SeoSection>
          ) : null}
        </div>
      ) : null}

      {activeSection === "promotion" ? (
        <SeoPromotionPlaces model={model} />
      ) : null}

      {activeSection === "health" ? (
        <div className="space-y-5">
          {hasCheckDetails ? (
            <details className={HOLDER_ITEM_CLASS}>
              <SeoFoldSummary className="min-h-11 justify-between px-4 py-2 text-sm font-medium">
                {t("actions.checkDetails")}
              </SeoFoldSummary>
              <div className="min-w-0 space-y-5 border-t p-3 sm:p-4">
                <SeoSummaryTiles
                  workspace={model.data}
                  filters={model.filters}
                />
                <SeoIndexStatus workspace={model.data} />
              </div>
            </details>
          ) : null}
          <SeoPageDetails model={model} overview={overview} />
          <SeoSiteCrawl
            workspace={model.data}
            openPage={openPage}
            action={<SeoCrawlNextButton model={model} />}
          />
          {research}
          <SeoStrategicPlanning model={model} hidePlaceNotes />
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
