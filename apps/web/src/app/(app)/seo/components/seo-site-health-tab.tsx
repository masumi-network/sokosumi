"use client";

import { Play } from "lucide-react";
import { useTranslations } from "next-intl";
import { useQueryState } from "nuqs";
import { type ReactNode, useRef } from "react";
import { Button } from "@/components/ui/button";
import { HOLDER_CLASS } from "@/components/ui/holder-surface";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useScrollChildIntoViewX } from "@/hooks/effects/use-scroll-child-into-view-x";
import {
  matchesMediaQuery,
  REDUCED_MOTION_MEDIA_QUERY,
} from "@/hooks/use-media-query";
import {
  type SeoAdvancedView,
  seoAdvanced,
  seoAdvancedViewParam,
} from "./seo-advanced-model";
import { SeoArticleDates } from "./seo-article-dates";
import { SeoAuditResearch } from "./seo-audit-research";
import { SeoComparisons } from "./seo-comparisons";
import { SeoIndexStatus } from "./seo-index-status";
import { SeoPageDetails } from "./seo-page-details";
import { SeoPriorities, seoBriefPriorities } from "./seo-priorities";
import { SeoEmpty } from "./seo-shared";
import { SeoSiteCrawl } from "./seo-site-crawl";
import { SeoCrawlNextButton } from "./seo-site-crawl-next";
import { SeoSiteIndexAction } from "./seo-site-index-action";
import { SeoCannibalization, SeoRefreshQueue } from "./seo-site-search-extra";
import { SeoSiteSpeed } from "./seo-site-speed";
import { SeoSummaryTiles } from "./seo-summary-tiles";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

/**
 * The Advanced tab (URL value `health`): the full diagnostics for expert readers, one sub tab per subject:
 * Crawl, Speed, Indexing, Pages, Content, Compare audits and Targeted checks. Failing speed, crawl and research items also surface inside
 * Actions as rows that open their sub tab here, so owners never miss them.
 */
export function SeoSiteHealthTab({
  model,
  openPage = () => {},
  jumpTarget = null,
  compareRunId,
  onJumpHandled,
}: {
  model: SeoWorkspaceModel;
  openPage?: (pageId: string) => void;
  /** The sub tab a row of Actions opens ("View in Advanced"); the tab scrolls into view. */
  jumpTarget?: SeoAdvancedView | null;
  compareRunId?: string;
  onJumpHandled?: () => void;
}) {
  const t = useTranslations("App.Seo");
  const [choice, setChoice] = useQueryState(
    "advancedView",
    seoAdvancedViewParam,
  );
  // The brief ranks pages too: a page with a priority and no open action shows it only here.
  const { views, overview, discovery, comparisons, run } = seoAdvanced(
    model.data,
    seoBriefPriorities(model).length > 0,
  );
  const [first] = views;
  const wanted = jumpTarget ?? choice;
  // A link to a sub tab whose section has no data now opens the first sub tab with data.
  const view = wanted && views.includes(wanted) ? wanted : first;
  const viewList = useRef<HTMLDivElement>(null);
  useScrollChildIntoViewX(
    viewList,
    () =>
      viewList.current?.querySelector<HTMLElement>(
        '[role="tab"][data-state="active"]',
      ),
    view,
  );
  const urlValue = (next: SeoAdvancedView) => (next === first ? null : next);

  function bindJumpAnchor(node: HTMLElement | null) {
    if (!node || !jumpTarget) return;
    onJumpHandled?.();
    // The URL keeps the sub tab of the jump, so it stays open once the jump is done. Replace: the jump already
    // pushed its tab, and one Back returns to Actions.
    if (view && choice !== urlValue(view))
      void setChoice(urlValue(view), { history: "replace" });
    requestAnimationFrame(() => {
      if (!node.isConnected) return;
      const panel =
        jumpTarget === "indexing"
          ? node.querySelector("[data-seo-console-actions]")?.closest("details")
          : null;
      if (jumpTarget === "compare" || jumpTarget === "checks")
        node.focus({ preventScroll: true });
      if (panel) {
        panel.open = true;
        panel.querySelector("summary")?.focus({ preventScroll: true });
      }
      (panel ?? node).scrollIntoView({
        behavior: matchesMediaQuery(REDUCED_MOTION_MEDIA_QUERY)
          ? "auto"
          : "smooth",
        block: panel ? "center" : "start",
      });
    });
  }

  if (!view) {
    return (
      <div className={HOLDER_CLASS}>
        <SeoEmpty
          title={t("health.empty")}
          body={t(
            model.data.availableActions.canRequestAnalysis
              ? "health.emptyBody"
              : "health.emptyBodyOff",
          )}
        >
          {model.data.availableActions.canRequestAnalysis ? (
            <Button
              variant="outline"
              onClick={() => model.setDialog("analysis")}
            >
              <Play />
              {t("runAnalysis")}
            </Button>
          ) : null}
        </SeoEmpty>
      </div>
    );
  }

  const sections: Record<SeoAdvancedView, ReactNode> = {
    compare: (
      <SeoComparisons
        key={JSON.stringify([
          model.data.scope.from,
          model.data.scope.to,
          model.data.scope.pageIds,
          model.pickedPlanId,
        ])}
        model={model}
        runs={comparisons}
        jumpId={compareRunId}
      />
    ),
    checks: run && (
      <section className={HOLDER_CLASS}>
        <h3 className="px-3 pt-2 font-semibold">{t("runMenu.advanced")}</h3>
        <div className="grid gap-3 p-3 sm:grid-cols-2">
          {run.kinds.map((kind) => (
            <Button
              key={kind}
              variant="outline"
              className="h-auto justify-start gap-3 p-4 text-start whitespace-normal"
              disabled={
                !run.ready ||
                model.pending ||
                model.updating ||
                model.waitingForGoogle
              }
              onClick={() => model.openAnalysis(kind)}
            >
              <Play aria-hidden />
              <span className="grid gap-1">
                <span>{t(`analysis.${kind}`)}</span>
                <span className="text-muted-foreground text-xs font-normal">
                  {t(
                    kind === "audit_light"
                      ? "runMenu.lightAuditHint"
                      : "runMenu.customCheckHint",
                  )}
                </span>
              </span>
            </Button>
          ))}
        </div>
      </section>
    ),
    crawl: (
      <>
        <SeoSiteCrawl
          workspace={model.data}
          openPage={openPage}
          action={<SeoCrawlNextButton model={model} />}
        />
        <SeoAuditResearch
          workspace={model.data}
          discovery={discovery}
          rows={["site"]}
        />
      </>
    ),
    // Experts read the whole table, also when every page passes.
    speed: (
      <>
        <SeoSiteSpeed workspace={model.data} />
        <SeoAuditResearch
          workspace={model.data}
          discovery={discovery}
          rows={["speed"]}
        />
      </>
    ),
    indexing: (
      <>
        <SeoSiteIndexAction model={model} />
        <SeoIndexStatus workspace={model.data} />
        <SeoAuditResearch
          workspace={model.data}
          discovery={discovery}
          rows={["console"]}
        />
      </>
    ),
    // The tests tile dates the last check.
    pages: (
      <>
        <SeoSummaryTiles workspace={model.data} filters={model.filters} />
        {/* The research checks belong to the verdicts over them: both say what the audit ran, the notes what it found. */}
        <SeoAuditResearch
          workspace={model.data}
          discovery={discovery}
          rows={["checks"]}
        />
        <SeoPriorities model={model} />
        <SeoPageDetails model={model} overview={overview} />
      </>
    ),
    content: (
      <>
        <SeoArticleDates workspace={model.data} />
        <SeoRefreshQueue workspace={model.data} />
        <SeoCannibalization workspace={model.data} />
      </>
    ),
  };
  const labels: Record<SeoAdvancedView, string> = {
    checks: t("runMenu.advanced"),
    compare: t("runMenu.compare"),
    crawl: t("health.views.crawl"),
    speed: t("health.views.speed"),
    indexing: t("health.views.indexing"),
    pages: t("health.views.pages"),
    content: t("health.views.content"),
  };

  return (
    <div
      ref={bindJumpAnchor}
      tabIndex={-1}
      id="seo-advanced"
      data-testid="seo-advanced"
      className="scroll-mt-20 rounded-lg focus-visible:outline-ring focus-visible:outline-2"
    >
      {views.length < 2 ? (
        <div className="space-y-5">{sections[view]}</div>
      ) : (
        // Selecting writes the URL, so arrow keys only move focus and Enter or Space selects.
        <Tabs
          value={view}
          onValueChange={(next) =>
            void setChoice(urlValue(next as SeoAdvancedView))
          }
          activationMode="manual"
          className="gap-4"
        >
          <TabsList
            ref={viewList}
            aria-label={t("health.views.label")}
            // Five tabs pass a phone's width: the row scrolls on its own, never the page.
            className="scroll-edge-x max-w-full justify-start overflow-x-auto [scrollbar-width:none]"
          >
            {views.map((item) => (
              <TabsTrigger key={item} value={item} className="flex-none px-3">
                {labels[item]}
              </TabsTrigger>
            ))}
          </TabsList>
          {views.map((item) => (
            <TabsContent key={item} value={item} className="space-y-5">
              {sections[item]}
            </TabsContent>
          ))}
        </Tabs>
      )}
    </div>
  );
}
