"use client";

import type { ProjectSeoAction } from "@sokosumi/core-client";
import { seoIssueKey } from "@sokosumi/utils";
import { ArrowRight, ChevronUp, Play, Plug, Plus, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { Fragment, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
} from "@/components/ui/holder-surface";
import { useSeoResultTranslations } from "@/i18n/use-seo-result-translations";
import { cn } from "@/lib/utils";
import {
  type SeoFixesQueue,
  seoFixesQueueOnPage,
  seoFixesQueueUrlGroups,
  seoIsContentAction,
  seoIsContentEvidence,
  seoIsContentFinding,
  seoQueueCategoryCounts,
} from "./seo-action-counts";
import {
  SeoActionWorklist,
  type SeoWorklistFindingItem,
  type SeoWorklistOtherRow,
} from "./seo-action-worklist";
import { SeoActionsQueueFilters } from "./seo-actions-queue-filters";
import {
  SEO_UNIFIED_QUEUE_CATEGORIES,
  type SeoSiteHealthJumpTarget,
  type SeoUnifiedQueueCategory,
  seoActionPageFilters,
  seoQueueRowBucket,
  seoSeasonalStatus,
  seoSiteSpeedIssues,
} from "./seo-actions-queue-model";
import { SeoCurrentDiscoveryActions } from "./seo-audit-discovery";
import { SeoContentPlanRow, SeoSeasonalRow } from "./seo-content-action-rows";
import { SeoDismissedFindings } from "./seo-overview";
import { SeoPlanFirstWave } from "./seo-plan-first-wave";
import type { SeoPlanLeverKey } from "./seo-plan-message-model";
import {
  seasonalIdeaTiming,
  seasonalPlanningOrder,
  useSeasonalClock,
} from "./seo-seasonal-ideas-model";
import {
  SEO_ROW_LIST_CLASS,
  SeoEmpty,
  SeoFoldSummary,
  SeoSection,
} from "./seo-shared";
import {
  SeoCrawlActionRow,
  SeoResearchActionRow,
} from "./seo-site-action-rows";
import { seoSiteSpeedRows } from "./seo-speed-model";
import { SeoSpeedPassingBar } from "./seo-speed-passing-bar";
import type { SeoEvidenceAction } from "./seo-worklist-evidence";
import { type SeoWorkspaceModel, seoActionKey } from "./use-seo-workspace";

export interface SeoActionsUnifiedProps {
  model: SeoWorkspaceModel;
  /** The queue sources, already narrowed by the focus lever. */
  queue: SeoFixesQueue;
  reportId?: string;
  activeFocus: SeoPlanLeverKey | null;
  dismissedActions: ProjectSeoAction[];
  dismissedEvidence: SeoEvidenceAction[];
  tracked: boolean;
  searchLoaded: boolean;
  csv: ReactNode;
  /** The chosen category and page live in the URL, so they survive a trip to another tab. */
  category: SeoUnifiedQueueCategory | null;
  pageId: string | null;
  onCategoryChange: (category: SeoUnifiedQueueCategory | null) => void;
  onPageChange: (pageId: string | null) => void;
  onOpenSiteHealth: (target: SeoSiteHealthJumpTarget) => void;
  /** The open promotion places: the authority focus links to them, since its work is off-site. */
  promotionCount?: number;
  onOpenPromotion?: () => void;
}

/**
 * Unified Fixes & actions queue (Variant A): combines Priority plan steps, audit actions & evidence,
 * unplanned & earlier-check findings, content & seasonal moves, and site crawl / research issues
 * inside one filterable queue with instant per-page filtering and a one-line Site speed summary.
 */
export function SeoActionsUnified({
  model,
  queue,
  reportId,
  activeFocus,
  dismissedActions,
  dismissedEvidence,
  tracked,
  searchLoaded,
  csv,
  category,
  pageId,
  onCategoryChange,
  onPageChange,
  onOpenSiteHealth,
  promotionCount = 0,
  onOpenPromotion,
}: SeoActionsUnifiedProps) {
  const t = useTranslations("App.Seo");
  const result = useSeoResultTranslations("App.Seo");
  const {
    overview,
    planMessage,
    searchResult,
    health: healthFindings,
    hasFirstWave,
  } = queue;

  const pageFilterOptions = seoActionPageFilters(
    model.data,
    seoFixesQueueUrlGroups(queue),
    t("pages.home"),
  );
  const effectivePage =
    pageFilterOptions.find((option) => option.id === pageId) ?? null;
  const effectivePageUrl = effectivePage?.url ?? null;

  // Compute global category counts so we know which categories exist in this workspace.
  const globalCategoryCounts = seoQueueCategoryCounts(queue);
  const totalQueueCount = globalCategoryCounts.all;
  const selectedCategory = category ?? "all";
  // Fall back to "all" only when the chosen category has zero items in the entire queue.
  const activeCategory: SeoUnifiedQueueCategory =
    selectedCategory !== "all" && globalCategoryCounts[selectedCategory] === 0
      ? "all"
      : selectedCategory;
  const shows = (slice: SeoUnifiedQueueCategory) =>
    activeCategory === "all" || activeCategory === slice;

  // Filter every queue source by the selected page.
  const onPage = seoFixesQueueOnPage(queue, effectivePageUrl);
  const categoryCounts = seoQueueCategoryCounts(onPage);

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
  const showPlan = shows("plan");
  // A saved action or an open issue about the page's content is content work; the rest are page fixes.
  const worklistActions = onPage.remainingActions.filter((action) =>
    shows(seoIsContentAction(onPage, action) ? "content" : "other"),
  );
  // A related search or page suggestion is content work; the other recommendations are page fixes.
  const worklistEvidence = onPage.evidence.filter((item) =>
    shows(seoIsContentEvidence(item) ? "content" : "other"),
  );
  const hasDismissedWorklist =
    dismissedActions.length > 0 || dismissedEvidence.length > 0;
  const worklistFindings: SeoWorklistFindingItem[] = [
    ...onPage.unplanned
      .filter((finding) =>
        shows(seoIsContentFinding(finding) ? "content" : "other"),
      )
      .map((finding) => ({
        kind: "finding" as const,
        key: `unplanned:${seoIssueKey(finding)}`,
        finding,
      })),
    ...(shows("earlier") ? onPage.earlier : []).map((finding) => ({
      kind: "finding" as const,
      key: `earlier:${seoIssueKey(finding)}`,
      finding,
      badgeLabel: t("actions.queue.stillOpenBadge"),
      isEarlier: true,
    })),
  ];
  const now = useSeasonalClock(onPage.seasonalIdeas.length > 0);
  const firstWaveShown = showPlan && hasFirstWave && Boolean(planMessage);
  const seasonalRows = (shows("content") ? onPage.seasonalIdeas : [])
    .toSorted(
      (a, b) => seasonalPlanningOrder(a, now) - seasonalPlanningOrder(b, now),
    )
    .map((idea) => ({
      due: seoSeasonalStatus(seasonalIdeaTiming(idea, now)) === "now",
      row: {
        kind: "row" as const,
        key: `seasonal:${JSON.stringify([
          idea.url,
          idea.country,
          idea.language,
          idea.keyword,
          idea.audience,
          idea.event?.date,
        ])}`,
        bucket: seoQueueRowBucket.seasonal(idea, now),
        node: <SeoSeasonalRow model={model} idea={idea} now={now} />,
      },
    }));
  // A seasonal page due now has a deadline: under the First wave it stays in view, above the closed fold.
  const dueSeasonal = firstWaveShown
    ? seasonalRows.filter((row) => row.due).map((row) => row.row)
    : [];
  // Content ideas and site problems sort into the one list by impact, beside the saved actions and findings.
  const otherRows: SeoWorklistOtherRow[] = [
    ...(shows("content") ? onPage.contentPlans : []).map((plan) => ({
      kind: "row" as const,
      key: `plan:${plan.idea.id}`,
      bucket: seoQueueRowBucket.contentPlan(plan.gap),
      node: <SeoContentPlanRow model={model} plan={plan} />,
    })),
    ...seasonalRows
      .filter(({ row }) => !dueSeasonal.includes(row))
      .map(({ row }) => row),
    ...(shows("site") ? onPage.crawlItems : []).map((item) => ({
      kind: "row" as const,
      key: `crawl:${item.id}`,
      bucket: seoQueueRowBucket.crawl(item),
      node: (
        <SeoCrawlActionRow
          workspace={model.data}
          item={item}
          onOpenSiteHealth={onOpenSiteHealth}
        />
      ),
    })),
    ...(shows("site") ? onPage.researchItems : []).map((item) => ({
      kind: "row" as const,
      key: `research:${item.id}`,
      bucket: seoQueueRowBucket.research(),
      node: (
        <SeoResearchActionRow
          workspace={model.data}
          item={item}
          onOpenSiteHealth={onOpenSiteHealth}
        />
      ),
    })),
  ];
  const mountWorklist =
    worklistActions.length > 0 ||
    worklistEvidence.length > 0 ||
    worklistFindings.length > 0 ||
    otherRows.length > 0 ||
    (activeCategory === "all" && hasDismissedWorklist) ||
    Boolean(model.shownAction);
  const visibleItemCount = categoryCounts[activeCategory];
  const restCount =
    worklistActions.length +
    worklistEvidence.length +
    worklistFindings.length +
    otherRows.length;
  // Under the First wave the rest is a closed fold: the plan is the work to do now. A chip, a page or a focus the
  // reader picked opens it, because then the rows are what they asked for.
  const foldRest = firstWaveShown && restCount > 0;
  const highlightedInWorklist =
    Boolean(model.highlightedAction) &&
    (worklistActions.some(
      (action) => seoActionKey(action) === model.highlightedAction,
    ) ||
      dismissedActions.some(
        (action) => seoActionKey(action) === model.highlightedAction,
      ) ||
      worklistFindings.some((item) => item.key === model.highlightedAction) ||
      worklistEvidence.some((item) => item.key === model.highlightedAction) ||
      otherRows.some((item) => item.key === model.highlightedAction));
  const restOpen =
    activeCategory !== "all" ||
    effectivePageUrl !== null ||
    Boolean(activeFocus) ||
    highlightedInWorklist ||
    Boolean(model.shownAction) ||
    Boolean(model.shownStrategy);

  const hasAnyDismissed =
    hasDismissedWorklist ||
    (model.data.availableActions.canEdit &&
      (queue.planDismissed.length > 0 ||
        healthFindings.dismissedRows.length > 0));
  const isTrulyEmpty =
    totalQueueCount === 0 && !hasAnyDismissed && !activeFocus;
  const speed = seoSiteSpeedIssues(model.data.siteSpeed);
  const speedWorst = model.data.siteSpeed?.rows.length
    ? (seoSiteSpeedRows(model.data.siteSpeed)[0]?.verdict.worst ??
      "needs_improvement")
    : "needs_improvement";

  const worklist = mountWorklist ? (
    <SeoActionWorklist
      actions={worklistActions}
      dialogActions={overview.actions}
      dismissed={activeCategory === "all" ? dismissedActions : []}
      dismissedEvidence={activeCategory === "all" ? dismissedEvidence : []}
      evidence={worklistEvidence}
      findings={worklistFindings}
      otherRows={otherRows}
      isExperiment={overview.isExperiment}
      severity={overview.actionSeverity}
      model={model}
    />
  ) : null;

  return (
    <div className="space-y-5">
      {activeFocus ? (
        <div className={HOLDER_CLASS}>
          <div
            data-testid="seo-actions-focus-filter"
            className={cn(
              HOLDER_ITEM_CLASS,
              "flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-xs",
            )}
          >
            <span className="text-foreground font-medium">
              {t("actions.focusFilter.active", {
                lever: t(`planMessage.levers.${activeFocus}`),
              })}
            </span>
            {/* Authority work is getting listed on other sites: the fixes below rarely hold it, Promotion does. */}
            {activeFocus === "authority" &&
            promotionCount > 0 &&
            onOpenPromotion ? (
              <Button
                type="button"
                size="sm"
                variant="link"
                onClick={onOpenPromotion}
                className="me-auto h-7 px-0 text-xs max-sm:min-h-11"
              >
                {t("actions.focusFilter.openPromotion", {
                  count: promotionCount,
                })}
                <ArrowRight aria-hidden className="size-3.5" />
              </Button>
            ) : null}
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
        </div>
      ) : null}

      {/* The speed table is on Advanced; here one line says how many pages miss Google's limits. */}
      {speed.hasIssues ? (
        <div className={HOLDER_CLASS}>
          <SeoSpeedPassingBar
            failing
            status={speedWorst}
            count={speed.issueCount}
            action={
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="shrink-0 max-sm:min-h-11"
                onClick={() => onOpenSiteHealth("speed")}
              >
                {t("actions.queue.openSiteHealth")}
                <ArrowRight aria-hidden className="size-3.5" />
              </Button>
            }
          />
        </div>
      ) : null}

      <SeoSection
        title={t("actions.queue.title")}
        actions={overview.actions.length ? csv : undefined}
        titleHidden={isTrulyEmpty}
      >
        <SeoActionsQueueFilters
          categories={visibleCategories}
          activeCategory={activeCategory}
          counts={categoryCounts}
          onCategory={(next) => onCategoryChange(next === "all" ? null : next)}
          pageOptions={pageFilterOptions}
          totalCount={totalQueueCount}
          selectedPageId={effectivePage?.id ?? null}
          onPage={onPageChange}
        />

        {showPlan && hasFirstWave && planMessage ? (
          <SeoPlanFirstWave
            model={model}
            message={{
              ...planMessage,
              steps: onPage.planSteps,
              dismissedSteps: onPage.planDismissed,
            }}
            reportId={reportId}
            focusLever={activeFocus}
          />
        ) : null}

        {dueSeasonal.length > 0 ? (
          <ul
            role="list"
            aria-label={t("keywords.seasonal.badge.now")}
            className={SEO_ROW_LIST_CLASS}
          >
            {dueSeasonal.map((row) => (
              <Fragment key={row.key}>{row.node}</Fragment>
            ))}
          </ul>
        ) : null}

        {worklist && foldRest ? (
          <details
            key={restOpen ? "open" : "closed"}
            open={restOpen}
            className="space-y-3"
          >
            <SeoFoldSummary className="text-foreground px-2 py-1 text-sm font-medium">
              {t("actions.queue.furtherActions", { count: restCount })}
            </SeoFoldSummary>
            {worklist}
            {/* A long list ends far from its head: the reader closes it where the reading ends. */}
            <div className="px-1">
              <Button
                variant="ghost"
                size="sm"
                onClick={(event) => {
                  const fold = event.currentTarget.closest("details");
                  if (!fold) return;
                  fold.open = false;
                  const head = fold.querySelector("summary");
                  head?.focus({ preventScroll: true });
                  head?.scrollIntoView({ block: "nearest" });
                }}
              >
                {t("overview.showLess")}
                <ChevronUp />
              </Button>
            </div>
          </details>
        ) : (
          worklist
        )}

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
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => onPageChange(null)}
              >
                {t("actions.queue.showAllPages")}
              </Button>
              {activeCategory !== "all" ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    onPageChange(null);
                    onCategoryChange(null);
                  }}
                >
                  {t("actions.queue.clearFilters")}
                </Button>
              ) : null}
            </div>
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

        {!speed.hasIssues && speed.passingCount > 0 ? (
          <SeoSpeedPassingBar
            footer
            count={speed.passingCount}
            action={
              <Button
                type="button"
                size="sm"
                variant="link"
                className="text-muted-foreground h-auto px-0 text-xs max-sm:min-h-11"
                onClick={() => onOpenSiteHealth("speed")}
              >
                {t("actions.queue.openSiteHealth")}
                <ArrowRight aria-hidden className="size-3.5" />
              </Button>
            }
          />
        ) : null}
      </SeoSection>

      {!activeFocus && activeCategory === "all" ? (
        <SeoCurrentDiscoveryActions
          workspace={model.data}
          result={searchResult}
        />
      ) : null}
    </div>
  );
}
