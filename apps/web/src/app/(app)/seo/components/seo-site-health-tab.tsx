"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import { cn } from "@/lib/utils";
import type { SeoSiteHealthJumpTarget } from "./seo-actions-queue-model";
import { SeoArticleDates } from "./seo-article-dates";
import { seoArticleHistory } from "./seo-article-dates-model";
import { currentDiscoveryResult } from "./seo-audit-discovery";
import { SeoAuditResearch } from "./seo-audit-research";
import { SeoIndexStatus } from "./seo-index-status";
import { seoOverviewModel } from "./seo-overview-model";
import { SeoPageDetails } from "./seo-page-details";
import { SeoPages } from "./seo-pages";
import { SeoEmpty, SeoFoldSummary } from "./seo-shared";
import { SeoSiteCrawl } from "./seo-site-crawl";
import { seoSiteCrawlView } from "./seo-site-crawl-model";
import { SeoCrawlNextButton } from "./seo-site-crawl-next";
import { SeoSiteSpeed } from "./seo-site-speed";
import { seoSpeedOutsideTable } from "./seo-speed-model";
import { SeoStrategicPlanning } from "./seo-strategic-planning";
import { lastAuditResearch } from "./seo-summary-model";
import { SeoSummaryTiles } from "./seo-summary-tiles";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

/**
 * Top-level Site health & diagnostics tab: Site speed, Site crawl, tracked Pages, Page details,
 * and collapsed Advanced & diagnostics (Audit research, Check details, Article dates, brief priorities).
 * Failing speed/crawl/research items also surface directly inside Actions so owners never miss them.
 */
export function SeoSiteHealthTab({
  model,
  openPage = () => {},
  jumpTarget = null,
  onJumpHandled,
}: {
  model: SeoWorkspaceModel;
  openPage?: (pageId: string) => void;
  /** Optional anchor jump requested from Actions (e.g. "View in Site health"). */
  jumpTarget?: SeoSiteHealthJumpTarget | null;
  onJumpHandled?: () => void;
}) {
  const t = useTranslations("App.Seo");
  const overview = seoOverviewModel(model.data);
  const searchResult = currentDiscoveryResult(model.data);
  const [advancedOpen, setAdvancedOpen] = useState(jumpTarget === "advanced");
  const [consumedJump, setConsumedJump] =
    useState<SeoSiteHealthJumpTarget | null>(null);
  if (jumpTarget === "advanced" && consumedJump !== "advanced") {
    setAdvancedOpen(true);
    setConsumedJump("advanced");
  } else if (jumpTarget !== "advanced" && consumedJump !== null) {
    setConsumedJump(null);
  }

  function bindHealthAnchor(target: SeoSiteHealthJumpTarget) {
    return (node: HTMLElement | null) => {
      if (!node || jumpTarget !== target) return;
      onJumpHandled?.();
      requestAnimationFrame(() => {
        node.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    };
  }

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
  const hasCheckDetails = Boolean(
    model.data.observations.length > 0 ||
      model.data.indexStatus?.pages.length ||
      model.data.indexTriage?.assessments.length,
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
      {hasHealthContent ? (
        <p className="text-muted-foreground px-1 text-sm">
          {t("health.intro")}
        </p>
      ) : null}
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
  );
}
