"use client";

import type {
  ProjectSeoAction,
  ProjectSeoWorkspace,
} from "@sokosumi/core-client";
import { seoIssueKey } from "@sokosumi/utils";
import { ArrowRight, Play, Plug, Plus, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode, useState } from "react";
import { Button } from "@/components/ui/button";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import {
  SEGMENTED_CONTROL_CLASS_NAME,
  SEGMENTED_CONTROL_ITEM_CLASS_NAME,
} from "@/components/ui/segmented-control-classes";
import { useSeoResultTranslations } from "@/i18n/use-seo-result-translations";
import { cn } from "@/lib/utils";
import {
  SeoActionWorklist,
  type SeoWorklistFindingItem,
} from "./seo-action-worklist";
import { SeoActionsPageFilter } from "./seo-actions-page-filter";
import {
  SEO_UNIFIED_QUEUE_CATEGORIES,
  type SeoSiteHealthJumpTarget,
  type SeoUnifiedQueueCategory,
  seoActionPageFilters,
  seoCrawlActionItems,
  seoMatchesPageFilter,
  seoResearchActionItems,
  seoSiteSpeedIssues,
} from "./seo-actions-queue-model";
import { SeoCurrentDiscoveryActions } from "./seo-audit-discovery";
import { SeoContentActionRows } from "./seo-content-action-rows";
import { contentPlanningIdeas } from "./seo-content-planning-model";
import { workspaceKeywordGroups } from "./seo-keyword-rows-model";
import { SeoDismissedFindings, seoHealthFindings } from "./seo-overview";
import { seoActionBucket, type seoOverviewModel } from "./seo-overview-model";
import { SeoPlanFirstWave } from "./seo-plan-first-wave";
import {
  type SeoPlanLeverKey,
  type SeoPlanMessageModel,
  seoPlanStepLever,
} from "./seo-plan-message-model";
import { SeoEmpty, SeoSection } from "./seo-shared";
import { SeoSiteActionRows } from "./seo-site-action-rows";
import { SeoSiteSpeed } from "./seo-site-speed";
import { SeoSpeedMark } from "./seo-speed-status";
import type { SeoEvidenceAction } from "./seo-worklist-evidence";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

export interface SeoActionsUnifiedProps {
  model: SeoWorkspaceModel;
  overview: ReturnType<typeof seoOverviewModel>;
  planMessage: SeoPlanMessageModel | null;
  reportId?: string;
  activeFocus: SeoPlanLeverKey | null;
  remainingActions: ProjectSeoAction[];
  dismissedActions: ProjectSeoAction[];
  evidence: SeoEvidenceAction[];
  dismissedEvidence: SeoEvidenceAction[];
  hasFirstWave: boolean;
  tracked: boolean;
  searchLoaded: boolean;
  searchResult?: NonNullable<ProjectSeoWorkspace["auditSearchConsole"]>[number];
  csv: ReactNode;
  initialCategory?: SeoUnifiedQueueCategory | null;
  onOpenSiteHealth: (target: SeoSiteHealthJumpTarget) => void;
}

function planStepUrls(step: SeoPlanMessageModel["steps"][number]) {
  return [step.pageUrl, ...step.actions.map((action) => action.pageUrl)];
}

function evidenceUrls(item: SeoEvidenceAction) {
  return [item.url, item.place?.page];
}

function findingUrls(
  finding: ReturnType<typeof seoOverviewModel>["issues"][number],
) {
  return [finding.pageUrl, finding.relatedPageUrl];
}

function isHighSeverity(severity: "critical" | "major" | "minor") {
  return severity === "critical" || severity === "major";
}

/**
 * Unified Fixes & actions queue (Variant A): combines Priority plan steps, audit actions & evidence,
 * unplanned & earlier-check findings, content & seasonal moves, and site crawl / research issues
 * inside one filterable queue with instant per-page filtering and conditional Site speed surfacing.
 */
export function SeoActionsUnified({
  model,
  overview,
  planMessage,
  reportId,
  activeFocus,
  remainingActions,
  dismissedActions,
  evidence,
  dismissedEvidence,
  hasFirstWave,
  tracked,
  searchLoaded,
  searchResult,
  csv,
  initialCategory,
  onOpenSiteHealth,
}: SeoActionsUnifiedProps) {
  const t = useTranslations("App.Seo");
  const result = useSeoResultTranslations("App.Seo");
  const [selectedPageUrl, setSelectedPageUrl] = useState<string | null>(null);
  const [selectedCategory, setSelectedCategory] =
    useState<SeoUnifiedQueueCategory>(initialCategory ?? "all");
  const [prevInitialCategory, setPrevInitialCategory] = useState<
    SeoUnifiedQueueCategory | null | undefined
  >(initialCategory);

  if (initialCategory !== prevInitialCategory) {
    setPrevInitialCategory(initialCategory);
    if (initialCategory) {
      setSelectedCategory(initialCategory);
    }
  }

  const deepLinkTrigger =
    model.shownAction ??
    model.highlightedAction ??
    (model.shownStrategy ? String(model.shownStrategy) : null);
  const [prevDeepLinkTrigger, setPrevDeepLinkTrigger] = useState<string | null>(
    deepLinkTrigger,
  );
  if (deepLinkTrigger !== prevDeepLinkTrigger) {
    setPrevDeepLinkTrigger(deepLinkTrigger);
    if (deepLinkTrigger) {
      setSelectedCategory("all");
      setSelectedPageUrl(null);
    }
  }

  // Gather all unified queue sources respecting strategic focus when active.
  const focusPlanSteps =
    hasFirstWave && planMessage
      ? activeFocus
        ? planMessage.steps.filter(
            (step) => seoPlanStepLever(step.kind) === activeFocus,
          )
        : planMessage.steps
      : [];
  const focusPlanDismissed =
    hasFirstWave && planMessage
      ? activeFocus
        ? planMessage.dismissedSteps.filter(
            (step) => seoPlanStepLever(step.kind) === activeFocus,
          )
        : planMessage.dismissedSteps
      : [];

  const healthFindings = seoHealthFindings(model.data, overview);
  const allUnplanned = activeFocus ? [] : healthFindings.unplanned;
  const allEarlier = activeFocus ? [] : healthFindings.earlierShown;

  const keywordIdeas = workspaceKeywordGroups(model.data).ideas;
  const allContentPlans =
    !activeFocus || activeFocus === "content"
      ? contentPlanningIdeas(keywordIdeas)
      : [];
  const allSeasonalIdeas =
    !activeFocus || activeFocus === "content"
      ? (model.data.seasonalIdeas ?? [])
      : [];

  const allCrawlItems =
    !activeFocus || activeFocus === "foundations"
      ? seoCrawlActionItems(model.data)
      : [];
  const allResearchItems =
    !activeFocus || activeFocus === "measurement"
      ? seoResearchActionItems(model.data, searchResult?.discovery)
      : [];

  const allItemUrlGroups: (readonly (string | null | undefined)[])[] = [
    ...focusPlanSteps.map(planStepUrls),
    ...remainingActions.map((action) => [action.pageUrl]),
    ...evidence.map(evidenceUrls),
    ...allUnplanned.map(findingUrls),
    ...allEarlier.map(findingUrls),
    ...allContentPlans.map((plan) => [plan.idea.pageUrl]),
    ...allSeasonalIdeas.map((idea) => [idea.url]),
    ...allCrawlItems.map((item) => item.urls),
    ...allResearchItems.map((item) => item.urls),
  ];

  const pageFilterOptions = seoActionPageFilters(
    model.data,
    allItemUrlGroups,
    t("pages.home"),
  );
  const effectivePageUrl =
    selectedPageUrl &&
    pageFilterOptions.some((option) => option.url === selectedPageUrl)
      ? selectedPageUrl
      : null;

  const totalQueueCount = allItemUrlGroups.length;

  // Compute global category counts so we know which categories exist in this workspace.
  const isActionHigh = (action: ProjectSeoAction) =>
    seoActionBucket(action, overview.actionSeverity(action)) === "high";
  const globalCategoryCounts: Record<SeoUnifiedQueueCategory, number> = {
    all: totalQueueCount,
    plan: focusPlanSteps.length,
    high:
      remainingActions.filter(isActionHigh).length +
      evidence.filter((item) => item.bucket === "high").length +
      allUnplanned.filter((f) => isHighSeverity(f.severity)).length +
      allEarlier.filter((f) => isHighSeverity(f.severity)).length,
    earlier: allEarlier.length,
    content: allContentPlans.length + allSeasonalIdeas.length,
    site: allCrawlItems.length + allResearchItems.length,
    other:
      remainingActions.filter((action) => !isActionHigh(action)).length +
      evidence.filter((item) => item.bucket !== "high").length +
      allUnplanned.filter((f) => !isHighSeverity(f.severity)).length,
  };

  // Fall back to "all" only when the chosen category has zero items in the entire queue.
  const activeCategory: SeoUnifiedQueueCategory =
    selectedCategory !== "all" && globalCategoryCounts[selectedCategory] === 0
      ? "all"
      : selectedCategory;

  // Filter every queue source by the selected page.
  const filteredPlanSteps = focusPlanSteps.filter((step) =>
    seoMatchesPageFilter(planStepUrls(step), effectivePageUrl),
  );
  const filteredPlanDismissed = focusPlanDismissed.filter((step) =>
    seoMatchesPageFilter(planStepUrls(step), effectivePageUrl),
  );
  const filteredActions = remainingActions.filter((action) =>
    seoMatchesPageFilter([action.pageUrl], effectivePageUrl),
  );
  const filteredEvidence = evidence.filter((item) =>
    seoMatchesPageFilter(evidenceUrls(item), effectivePageUrl),
  );
  const filteredUnplanned = allUnplanned.filter((finding) =>
    seoMatchesPageFilter(findingUrls(finding), effectivePageUrl),
  );
  const filteredEarlier = allEarlier.filter((finding) =>
    seoMatchesPageFilter(findingUrls(finding), effectivePageUrl),
  );
  const filteredContentPlans = allContentPlans.filter((plan) =>
    seoMatchesPageFilter([plan.idea.pageUrl], effectivePageUrl),
  );
  const filteredSeasonalIdeas = allSeasonalIdeas.filter((idea) =>
    seoMatchesPageFilter([idea.url], effectivePageUrl),
  );
  const filteredCrawlItems = allCrawlItems.filter((item) =>
    seoMatchesPageFilter(item.urls, effectivePageUrl),
  );
  const filteredResearchItems = allResearchItems.filter((item) =>
    seoMatchesPageFilter(item.urls, effectivePageUrl),
  );

  const filteredHighActions = filteredActions.filter(isActionHigh);
  const filteredOtherActions = filteredActions.filter(
    (action) => !isActionHigh(action),
  );
  const filteredHighEvidence = filteredEvidence.filter(
    (item) => item.bucket === "high",
  );
  const filteredOtherEvidence = filteredEvidence.filter(
    (item) => item.bucket !== "high",
  );
  const filteredHighUnplanned = filteredUnplanned.filter((f) =>
    isHighSeverity(f.severity),
  );
  const filteredMinorUnplanned = filteredUnplanned.filter(
    (f) => !isHighSeverity(f.severity),
  );
  const filteredHighEarlier = filteredEarlier.filter((f) =>
    isHighSeverity(f.severity),
  );

  const categoryCounts: Record<SeoUnifiedQueueCategory, number> = {
    all:
      filteredPlanSteps.length +
      filteredActions.length +
      filteredEvidence.length +
      filteredUnplanned.length +
      filteredEarlier.length +
      filteredContentPlans.length +
      filteredSeasonalIdeas.length +
      filteredCrawlItems.length +
      filteredResearchItems.length,
    plan: filteredPlanSteps.length,
    high:
      filteredHighActions.length +
      filteredHighEvidence.length +
      filteredHighUnplanned.length +
      filteredHighEarlier.length,
    earlier: filteredEarlier.length,
    content: filteredContentPlans.length + filteredSeasonalIdeas.length,
    site: filteredCrawlItems.length + filteredResearchItems.length,
    other:
      filteredOtherActions.length +
      filteredOtherEvidence.length +
      filteredMinorUnplanned.length,
  };

  const nonEmptyCategories = SEO_UNIFIED_QUEUE_CATEGORIES.filter(
    (category) =>
      category !== "all" &&
      (categoryCounts[category] > 0 ||
        (effectivePageUrl !== null && category === activeCategory)),
  );
  const visibleCategories: SeoUnifiedQueueCategory[] =
    nonEmptyCategories.length >= 2
      ? ["all", ...nonEmptyCategories]
      : effectivePageUrl !== null && activeCategory !== "all"
        ? ["all", activeCategory]
        : [];

  // Decide which slices render for the active category.
  const showPlan = activeCategory === "all" || activeCategory === "plan";
  const showWorklist =
    activeCategory === "all" ||
    activeCategory === "high" ||
    activeCategory === "other";
  const worklistActions =
    activeCategory === "other" ? filteredOtherActions : filteredActions;
  const worklistEvidence =
    activeCategory === "other" ? filteredOtherEvidence : filteredEvidence;
  const worklistFilter = activeCategory === "high" ? "high" : "all";
  const hasVisibleWorklistRows =
    activeCategory === "high"
      ? filteredHighActions.length > 0 || filteredHighEvidence.length > 0
      : worklistActions.length > 0 || worklistEvidence.length > 0;
  const hasDismissedWorklist =
    dismissedActions.length > 0 || dismissedEvidence.length > 0;
  const visibleUnplanned =
    activeCategory === "all"
      ? filteredUnplanned
      : activeCategory === "high"
        ? filteredHighUnplanned
        : activeCategory === "other"
          ? filteredMinorUnplanned
          : [];
  const visibleEarlier =
    activeCategory === "all" || activeCategory === "earlier"
      ? filteredEarlier
      : activeCategory === "high"
        ? filteredHighEarlier
        : [];
  const worklistFindings: SeoWorklistFindingItem[] = [
    ...visibleUnplanned.map((finding) => ({
      kind: "finding" as const,
      key: `unplanned:${seoIssueKey(finding)}`,
      finding,
    })),
    ...visibleEarlier.map((finding) => ({
      kind: "finding" as const,
      key: `earlier:${seoIssueKey(finding)}`,
      finding,
      badgeLabel: t("actions.queue.stillOpenBadge"),
      isEarlier: true,
    })),
  ];
  const mountWorklist =
    (showWorklist && hasVisibleWorklistRows) ||
    worklistFindings.length > 0 ||
    (activeCategory === "all" && hasDismissedWorklist) ||
    Boolean(model.shownAction);
  const visibleContentPlans =
    activeCategory === "all" || activeCategory === "content"
      ? filteredContentPlans
      : [];
  const visibleSeasonalIdeas =
    activeCategory === "all" || activeCategory === "content"
      ? filteredSeasonalIdeas
      : [];
  const visibleCrawlItems =
    activeCategory === "all" || activeCategory === "site"
      ? filteredCrawlItems
      : [];
  const visibleResearchItems =
    activeCategory === "all" || activeCategory === "site"
      ? filteredResearchItems
      : [];

  const visibleItemCount =
    (showPlan ? filteredPlanSteps.length : 0) +
    (showWorklist
      ? activeCategory === "high"
        ? filteredHighActions.length + filteredHighEvidence.length
        : worklistActions.length + worklistEvidence.length
      : 0) +
    visibleUnplanned.length +
    visibleEarlier.length +
    visibleContentPlans.length +
    visibleSeasonalIdeas.length +
    visibleCrawlItems.length +
    visibleResearchItems.length;

  const hasAnyDismissed =
    hasDismissedWorklist ||
    (model.data.availableActions.canEdit &&
      (focusPlanDismissed.length > 0 ||
        healthFindings.dismissedRows.length > 0));
  const isTrulyEmpty =
    totalQueueCount === 0 && !hasAnyDismissed && !activeFocus;
  const speed = seoSiteSpeedIssues(model.data.siteSpeed);

  return (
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

      {speed.hasIssues ? <SeoSiteSpeed workspace={model.data} /> : null}

      <SeoSection
        title={t("actions.queue.title")}
        description={t("actions.queue.description")}
        actions={overview.actions.length ? csv : undefined}
        titleHidden={isTrulyEmpty}
      >
        {visibleCategories.length > 1 || pageFilterOptions.length > 0 ? (
          <div className={cn(HOLDER_ITEM_CLASS, "space-y-2 p-2")}>
            {visibleCategories.length > 1 ? (
              <div
                data-testid="seo-actions-category-filter"
                className="flex min-w-0 flex-col gap-1 sm:flex-row sm:items-center sm:gap-2.5"
              >
                <span className="text-muted-foreground shrink-0 text-xs font-medium sm:w-16">
                  {t("actions.queue.categoryLabel")}
                </span>
                <fieldset
                  className={cn(
                    SEGMENTED_CONTROL_CLASS_NAME,
                    "scroll-edge-x min-w-0 overflow-x-auto max-sm:flex max-sm:w-full",
                  )}
                >
                  <legend className="sr-only">
                    {t("actions.queue.filterLabel")}
                  </legend>
                  {visibleCategories.map((category) => {
                    const active = activeCategory === category;
                    return (
                      <button
                        key={category}
                        type="button"
                        aria-pressed={active}
                        data-state={active ? "on" : "off"}
                        className={cn(
                          SEGMENTED_CONTROL_ITEM_CLASS_NAME,
                          "flex-none max-sm:h-10",
                        )}
                        onClick={() => setSelectedCategory(category)}
                      >
                        <span>{t(`actions.queue.categories.${category}`)}</span>
                        <span className="text-muted-foreground text-xs tabular-nums">
                          {categoryCounts[category]}
                        </span>
                      </button>
                    );
                  })}
                </fieldset>
              </div>
            ) : null}

            {pageFilterOptions.length > 0 ? (
              <div
                className={cn(
                  visibleCategories.length > 1 && "border-border border-t pt-2",
                )}
              >
                <SeoActionsPageFilter
                  options={pageFilterOptions}
                  totalCount={totalQueueCount}
                  selectedPageUrl={effectivePageUrl}
                  onSelect={setSelectedPageUrl}
                  label={t("actions.queue.pageLabel")}
                />
              </div>
            ) : null}
          </div>
        ) : null}

        {showPlan && hasFirstWave && planMessage ? (
          <SeoPlanFirstWave
            model={model}
            message={{
              ...planMessage,
              steps: filteredPlanSteps,
              dismissedSteps: filteredPlanDismissed,
            }}
            reportId={reportId}
            focusLever={activeFocus}
          />
        ) : null}

        {visibleContentPlans.length > 0 || visibleSeasonalIdeas.length > 0 ? (
          <SeoContentActionRows
            model={model}
            contentPlans={visibleContentPlans}
            seasonalIdeas={visibleSeasonalIdeas}
          />
        ) : null}

        {visibleCrawlItems.length > 0 || visibleResearchItems.length > 0 ? (
          <SeoSiteActionRows
            workspace={model.data}
            crawlItems={visibleCrawlItems}
            researchItems={visibleResearchItems}
            onOpenSiteHealth={onOpenSiteHealth}
          />
        ) : null}

        {mountWorklist ? (
          <SeoActionWorklist
            actions={showWorklist ? worklistActions : []}
            dialogActions={overview.actions}
            dismissed={activeCategory === "all" ? dismissedActions : []}
            dismissedEvidence={
              activeCategory === "all" ? dismissedEvidence : []
            }
            evidence={showWorklist ? worklistEvidence : []}
            findings={worklistFindings}
            externalFilter={worklistFilter}
            hideFilterBar
            isExperiment={overview.isExperiment}
            severity={overview.actionSeverity}
            model={model}
          />
        ) : null}

        {effectivePageUrl && visibleItemCount === 0 ? (
          <div
            className={cn(
              HOLDER_ITEM_CLASS,
              "flex flex-wrap items-center justify-between gap-2 px-4 py-4 text-sm",
            )}
          >
            <p className="text-muted-foreground">
              {t("actions.queue.noMatchForPage")}
            </p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setSelectedPageUrl(null)}
            >
              {t("actions.queue.showAllPages")}
            </Button>
          </div>
        ) : activeFocus && totalQueueCount === 0 && !hasAnyDismissed ? (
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
        ) : isTrulyEmpty ? (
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
            {overview.emptyState === "issues" ? null : overview.emptyState ===
                "no_fixes" &&
              searchLoaded &&
              model.data.availableActions.canEdit ? (
              <Button variant="outline" onClick={() => model.setDialog("page")}>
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
        ) : null}

        {tracked && !isTrulyEmpty ? (
          <p className="text-muted-foreground px-2 text-xs">
            {t("actions.help")}
          </p>
        ) : null}

        {activeCategory === "all" ? (
          <SeoDismissedFindings
            model={model}
            dismissedRows={healthFindings.dismissedRows}
          />
        ) : null}

        {healthFindings.hasFailedChecks &&
        !(
          overview.emptyState === "incomplete" &&
          !overview.actions.length &&
          !model.data.strategy?.actions.length
        ) ? (
          <p className="text-muted-foreground px-2 text-sm">
            {result("actions.checksIncompleteBody")}
          </p>
        ) : null}
      </SeoSection>

      {!activeFocus && activeCategory === "all" ? (
        <SeoCurrentDiscoveryActions
          workspace={model.data}
          result={searchResult}
        />
      ) : null}

      {!speed.hasIssues && speed.passingCount > 0 ? (
        <div
          data-testid="seo-speed-passing-bar"
          className={cn(
            HOLDER_ITEM_CLASS,
            "flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-sm",
          )}
        >
          <SeoSpeedMark status="good">
            {t("actions.queue.speedPassing", { count: speed.passingCount })}
          </SeoSpeedMark>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="shrink-0 max-sm:min-h-11"
            onClick={() => onOpenSiteHealth("speed")}
          >
            {t("actions.queue.openSiteHealth")}
            <ArrowRight aria-hidden className="size-3.5" />
          </Button>
        </div>
      ) : null}
    </div>
  );
}
