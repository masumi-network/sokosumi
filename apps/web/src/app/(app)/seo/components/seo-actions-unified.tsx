"use client";

import type { ProjectSeoAction } from "@sokosumi/core-client";
import { seoIssueKey } from "@sokosumi/utils";
import { ArrowRight, Play, Plug, Plus } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
} from "@/components/ui/holder-surface";
import { cn } from "@/lib/utils";
import {
  type SeoFixesQueue,
  seoFixesQueueCount,
  seoFixesQueueOnPage,
  seoFixesQueueUrlGroups,
  seoQueueCategoryCounts,
  seoQueueForCategory,
} from "./seo-action-counts";
import {
  SeoActionWorklist,
  type SeoWorklistFindingItem,
  type SeoWorklistLeadRow,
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
import {
  SeoPlanFirstWave,
  seoPlanStepHighlighted,
  seoPlanStepLead,
} from "./seo-plan-first-wave";
import { type SeoPlanLeverKey } from "./seo-plan-message-model";
import { SeoPlanStep } from "./seo-plan-step";
import { normalizeQuery } from "./seo-search-model";
import {
  seasonalIdeaTiming,
  seasonalPlanningOrder,
  useSeasonalClock,
} from "./seo-seasonal-ideas-model";
import { SeoEmpty, SeoSection } from "./seo-shared";
import {
  SeoCrawlActionRow,
  SeoResearchActionRow,
} from "./seo-site-action-rows";
import { seoSiteSpeedRows } from "./seo-speed-model";
import { SeoSpeedPassingBar } from "./seo-speed-passing-bar";
import type { SeoEvidenceAction } from "./seo-worklist-evidence";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

export interface SeoActionsUnifiedProps {
  model: SeoWorkspaceModel;
  /** The full queue so each filter can be selected independently. */
  queue: SeoFixesQueue;
  reportId?: string;
  activeFocus: SeoPlanLeverKey | null;
  /** The plan's reasoning for the filtered rows, shown under the filters. */
  planContext?: (embedded: boolean) => ReactNode;
  dismissedActions: ProjectSeoAction[];
  dismissedEvidence: SeoEvidenceAction[];
  tracked: boolean;
  searchLoaded: boolean;
  csv: ReactNode;
  /** The chosen category and page live in the URL, so they survive a trip to another tab. */
  category: SeoUnifiedQueueCategory | null;
  pageId: string | null;
  onShowAll?: () => void;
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
  planContext,
  dismissedActions,
  dismissedEvidence,
  tracked,
  searchLoaded,
  csv,
  category,
  pageId,
  onShowAll,
  onCategoryChange,
  onPageChange,
  onOpenSiteHealth,
  promotionCount = 0,
  onOpenPromotion,
}: SeoActionsUnifiedProps) {
  const t = useTranslations("App.Seo");
  const {
    overview,
    planMessage,
    searchResult,
    health: healthFindings,
    hasFirstWave,
  } = queue;

  // A legacy focus link and a category pick select the same view. Page stays independent.
  const globalCounts = seoQueueCategoryCounts(queue);
  const totalQueueCount = globalCounts.all;
  const activeCategory =
    activeFocus ?? (category && globalCounts[category] ? category : "all");
  const selected = seoQueueForCategory(queue, activeCategory);
  const pageFilterOptions = seoActionPageFilters(
    model.data,
    seoFixesQueueUrlGroups(queue),
    t("pages.home"),
    selected === queue ? undefined : seoFixesQueueUrlGroups(selected),
  );
  const effectivePage =
    pageFilterOptions.find((option) => option.id === pageId) ?? null;
  const effectivePageUrl = effectivePage?.url ?? null;
  const categoryCounts = effectivePageUrl
    ? seoQueueCategoryCounts(seoFixesQueueOnPage(queue, effectivePageUrl))
    : globalCounts;
  const visibleCategories = SEO_UNIFIED_QUEUE_CATEGORIES.filter(
    (key) => key === "all" || globalCounts[key] > 0 || key === activeCategory,
  );
  const onPage = seoFixesQueueOnPage(selected, effectivePageUrl);
  const single = Boolean(activeFocus && seoFixesQueueCount(onPage) === 1);
  const directMatch = single && model.filters?.focus && !effectivePageUrl;
  const worklistActions = onPage.remainingActions;
  const worklistEvidence = onPage.evidence;
  const hasDismissedWorklist =
    dismissedActions.length > 0 || dismissedEvidence.length > 0;
  const worklistFindings: SeoWorklistFindingItem[] = [
    ...onPage.unplanned.map((finding) => ({
      kind: "finding" as const,
      key: `unplanned:${seoIssueKey(finding)}`,
      finding,
    })),
    ...onPage.earlier.map((finding) => ({
      kind: "finding" as const,
      key: `earlier:${seoIssueKey(finding)}`,
      finding,
      badgeLabel: t("actions.queue.stillOpenBadge"),
      isEarlier: true,
    })),
  ];
  const now = useSeasonalClock(onPage.seasonalIdeas.length > 0);
  const { canEdit } = model.data.availableActions;
  const planSteps = onPage.planSteps;
  const planDismissed = canEdit ? onPage.planDismissed : [];
  const planChipShown = visibleCategories.includes("plan");
  const planCardShown =
    activeCategory === "plan" &&
    (planSteps.length > 0 || planDismissed.length > 0);
  const firstWaveShown =
    hasFirstWave &&
    Boolean(planMessage) &&
    (activeCategory === "all" || planSteps.length > 0);
  const planLead = planMessage ? seoPlanStepLead(planMessage) : "";
  const planRows: SeoWorklistLeadRow[] = planCardShown
    ? []
    : planSteps.map((step) => {
        const highlighted = seoPlanStepHighlighted(
          step,
          model.highlightedAction,
        );
        return {
          kind: "row" as const,
          key: `step:${step.index}:${single}`,
          bucket: "high" as const,
          highlighted,
          node: (
            <SeoPlanStep
              step={step}
              defaultOpen={highlighted || single}
              highlighted={highlighted}
              lead={planLead}
              model={model}
              className="px-3"
            />
          ),
        };
      });
  const move = activeCategory === "content" ? model.shownMove : null;
  const orderedSeasonal = onPage.seasonalIdeas.toSorted(
    (a, b) => seasonalPlanningOrder(a, now) - seasonalPlanningOrder(b, now),
  );
  const targetSeasonal =
    move?.kind === "seasonal"
      ? orderedSeasonal.find(
          (idea) =>
            !seasonalIdeaTiming(idea, now).passed &&
            normalizeQuery(idea.keyword) === move.keyword,
        )
      : undefined;
  const seasonalRows = orderedSeasonal.map((idea) => ({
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
      node: (
        <SeoSeasonalRow
          startOpen={single || idea === targetSeasonal}
          model={model}
          idea={idea}
          now={now}
        />
      ),
    },
  }));
  // A seasonal page due now has a deadline: under the First wave it stays in view, above the closed fold.
  const dueSeasonal = firstWaveShown
    ? seasonalRows.filter((row) => row.due).map((row) => row.row)
    : [];
  // Content ideas and site problems sort into the one list by impact, beside the saved actions and findings.
  const otherRows: SeoWorklistOtherRow[] = [
    ...onPage.contentPlans.map((plan) => ({
      kind: "row" as const,
      key: `plan:${plan.idea.id}`,
      bucket: seoQueueRowBucket.contentPlan(plan.gap),
      node: (
        <SeoContentPlanRow
          startOpen={
            single || (move?.kind === "content" && plan.idea.id === move.id)
          }
          model={model}
          plan={plan}
        />
      ),
    })),
    ...seasonalRows
      .filter(({ row }) => !dueSeasonal.includes(row))
      .map(({ row }) => row),
    ...onPage.crawlItems.map((item) => ({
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
    ...onPage.researchItems.map((item) => ({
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
  // A specific keyword link leads with that move even when it would sort below the fold.
  const targetMove =
    move?.kind === "content"
      ? otherRows.find((row) => row.key === "plan:" + move.id)
      : seasonalRows.find(
          (_, index) => orderedSeasonal[index] === targetSeasonal,
        )?.row;
  const mountWorklist =
    worklistActions.length > 0 ||
    worklistEvidence.length > 0 ||
    worklistFindings.length > 0 ||
    otherRows.length > 0 ||
    planRows.length > 0 ||
    ((activeCategory === "all" || activeFocus) && hasDismissedWorklist) ||
    Boolean(model.shownAction);
  const visibleItemCount = categoryCounts[activeCategory];
  const hasAnyDismissed =
    hasDismissedWorklist ||
    planDismissed.length > 0 ||
    (activeCategory === "all" &&
      canEdit &&
      healthFindings.dismissedRows.length > 0);
  const relatedOnly =
    activeFocus &&
    visibleItemCount === 0 &&
    !effectivePageUrl &&
    (hasAnyDismissed ||
      (activeFocus === "authority" && promotionCount && onOpenPromotion));
  const isTrulyEmpty =
    totalQueueCount === 0 && !hasAnyDismissed && !activeFocus;
  const speed = seoSiteSpeedIssues(model.data.siteSpeed);
  const speedWorst = model.data.siteSpeed?.rows.length
    ? (seoSiteSpeedRows(model.data.siteSpeed)[0]?.verdict.worst ??
      "needs_improvement")
    : "needs_improvement";

  const worklist = mountWorklist ? (
    <SeoActionWorklist
      startOpen={single}
      actions={worklistActions}
      dialogActions={overview.actions}
      dismissed={
        activeCategory === "all" || activeFocus ? dismissedActions : []
      }
      dismissedEvidence={
        activeCategory === "all" || activeFocus ? dismissedEvidence : []
      }
      evidence={worklistEvidence}
      findings={worklistFindings}
      otherRows={
        targetMove ? otherRows.filter((row) => row !== targetMove) : otherRows
      }
      // A seasonal page due now has a deadline: it follows the plan's steps, ahead of the sorted rows.
      leadRows={[
        ...(targetMove ? [targetMove] : []),
        ...planRows,
        ...dueSeasonal.filter((row) => row !== targetMove),
      ]}
      isExperiment={overview.isExperiment}
      severity={overview.actionSeverity}
      model={model}
    />
  ) : null;

  return (
    <div className="space-y-5">
      {/* The speed table is on Advanced; here one line says how many pages miss Google's limits. */}
      {!activeFocus && speed.hasIssues ? (
        <div className={HOLDER_CLASS}>
          <SeoSpeedPassingBar
            failing
            status={speedWorst}
            count={speed.issueCount}
            total={model.data.siteSpeed?.rows.length ?? 0}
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
        title={
          activeFocus
            ? t(`planMessage.levers.${activeFocus}`) +
              " · " +
              t("planMessage.focusAreas.actionCount", {
                count: visibleItemCount,
              })
            : t("actions.queue.title")
        }
        actions={
          directMatch || relatedOnly ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                onShowAll?.();
                onCategoryChange(null);
              }}
            >
              {t("actions.focusFilter.showAll")}
            </Button>
          ) : overview.actions.length ? (
            csv
          ) : undefined
        }
        titleHidden={isTrulyEmpty}
      >
        {directMatch ? null : (
          <SeoActionsQueueFilters
            categories={visibleCategories}
            activeCategory={activeCategory}
            counts={categoryCounts}
            onCategory={(next) =>
              onCategoryChange(next === "all" ? null : next)
            }
            pageOptions={pageFilterOptions}
            totalCount={seoFixesQueueCount(selected)}
            selectedPageId={effectivePage?.id ?? null}
            onPage={onPageChange}
          />
        )}
        {planCardShown && planMessage ? (
          <SeoPlanFirstWave
            model={model}
            message={{
              ...planMessage,
              steps: onPage.planSteps,
              dismissedSteps: onPage.planDismissed,
            }}
            reportId={reportId}
            focusLever={activeFocus}
            context={planContext?.(true)}
          />
        ) : activeFocus || !planChipShown ? (
          // No Priority plan chip to open the card with: the plan's focus areas stand alone, so they stay reachable.
          planContext?.(false)
        ) : null}

        {/* One flat list under every filter: the plan's steps lead, the rest follow in view. */}
        {worklist}
        {/* Authority work is getting listed on other sites: the fixes below rarely hold it, Promotion does. */}
        {activeFocus === "authority" &&
        promotionCount > 0 &&
        onOpenPromotion ? (
          <div className="px-2">
            <Button
              type="button"
              size="sm"
              variant="link"
              onClick={onOpenPromotion}
              className="h-7 px-0 text-xs max-sm:min-h-11"
            >
              {t("actions.focusFilter.openPromotion", {
                count: promotionCount,
              })}
              <ArrowRight aria-hidden className="size-3.5" />
            </Button>
          </div>
        ) : null}
        {!planCardShown && planMessage && planDismissed.length > 0 ? (
          <SeoPlanFirstWave
            dismissedOnly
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
        ) : activeFocus && visibleItemCount === 0 && !relatedOnly ? (
          <SeoEmpty
            title={t("actions.focusFilter.emptyTitle", {
              lever: t(`planMessage.levers.${activeFocus}`),
            })}
            body={
              totalQueueCount ? t("actions.focusFilter.emptyBody") : undefined
            }
          >
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                onShowAll?.();
                onCategoryChange(null);
              }}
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
            {t("actions.checksIncompleteBody")}
          </p>
        ) : null}

        {!activeFocus && !speed.hasIssues && speed.passingCount > 0 ? (
          <SeoSpeedPassingBar
            footer
            count={speed.passingCount}
            total={model.data.siteSpeed?.rows.length ?? 0}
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
