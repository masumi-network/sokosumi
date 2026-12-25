"use client";

import { ArrowUpRight, Eye, Info } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { ProjectFindButton } from "@/app/projects/components/project-find-button";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { seoIndexHref } from "../seo-href";
import { seoAuditNameIsHome } from "./seo-audit-name";
import { SeoPagePicker } from "./seo-scope-bar";
import { useSeoFindSlot } from "./seo-searchable-content";
import { SeoPageLink } from "./seo-shared";
import { savedSeoStatistics } from "./seo-statistics-model";
import { SeoWorkspaceMenu } from "./seo-workspace-menu";
import type { SeoReportFileProps } from "./use-seo-report-files";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

/**
 * The header over the tabs, on one line: the way back, the audit name and the pages on the left; the controls of
 * Find, the controls of the checks card and the "..." menu on the right. The notices that hold on every tab follow it, then the
 * checks card and the tabs.
 */
export function SeoWorkspaceHeader({
  model,
  listProjectId,
  versions,
  unavailable,
  pagePicker,
  datesButton,
  actions,
  checksCard,
}: {
  model: SeoWorkspaceModel;
  listProjectId: string | null;
  versions: SeoReportFileProps["versions"];
  unavailable: boolean;
  /** The page picker stands in the header line of every tab. */
  pagePicker: boolean;
  /** The closed date filter beside the page picker, when the timeline does not hold it. */
  datesButton: ReactNode;
  /** The controls of the checks card: "Other dates" and the run, after Find. */
  actions?: ReactNode;
  /** The checks card follows: the header keeps its room over it. */
  checksCard: boolean;
}) {
  const t = useTranslations("App.Seo");
  const tSearch = useTranslations("App.PageSearch");
  const findSlot = useSeoFindSlot();
  // The notices under the header; any of them keeps the full room over the timeline.
  const historyNotice = !unavailable && model.data.history.limited;
  const readOnlyNotice = !model.data.availableActions.canEdit;
  const noticeShown =
    historyNotice ||
    readOnlyNotice ||
    (model.filters.tab !== "agent" &&
      (model.statisticsSync.state === "loading" ||
        model.statisticsSync.state === "failed"));
  const scopePage =
    model.data.scope.pageIds.length === 1
      ? model.data.pages.find((page) => page.id === model.data.scope.pageIds[0])
      : undefined;
  const homeTitle = Boolean(
    scopePage &&
      model.data.auditName &&
      seoAuditNameIsHome(model.data.auditName, scopePage.url),
  );
  return (
    <>
      {/* One line holds the way back, the title, the pages and every action; it wraps on a narrow screen, the
          actions to the right of their own row. */}
      {/* The checks card stands close under the header, as one block with it: 12 px. A notice or an alert under
          the header keeps the full room. */}
      <div
        className={cn(
          "flex min-h-10 flex-wrap items-center gap-x-4 gap-y-2",
          // Find opens in this row, so the row stays in view while it holds a query: the count and the steps
          // are still at hand after a step scrolls the page. The offsets are the ones the Find row uses.
          "has-[[data-page-search-toolbar]_input:not(:placeholder-shown)]:bg-background has-[[data-page-search-toolbar]_input:not(:placeholder-shown)]:sticky has-[[data-page-search-toolbar]_input:not(:placeholder-shown)]:-top-4 has-[[data-page-search-toolbar]_input:not(:placeholder-shown)]:z-10 md:has-[[data-page-search-toolbar]_input:not(:placeholder-shown)]:top-0",
          checksCard && !noticeShown && !model.result.isError && "mb-3",
        )}
      >
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <Link
            href={seoIndexHref(listProjectId)}
            // A way back, not a link in a sentence: quiet words, no underline. The slash after it says the title
            // is a page under it.
            className="text-muted-foreground hover:text-foreground focus-visible:ring-ring hit-area rounded-sm text-sm whitespace-nowrap transition-colors outline-none focus-visible:ring-2"
          >
            {t("audits.all")}
          </Link>
          <span aria-hidden className="text-muted-foreground text-sm">
            /
          </span>
          {model.data.auditName ? (
            // The one h1 of the page: the checks card and each section of a tab are h2 under it.
            <h1 className="min-w-0 text-lg font-semibold break-words">
              {/* A name that is the host of the one page links that page itself: a line with its address under
                  it said the same thing twice. */}
              {homeTitle && scopePage ? (
                <Link
                  href={scopePage.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="group/title inline-flex max-w-full items-center gap-1 underline-offset-4 hover:underline"
                >
                  <bdi className="min-w-0 [overflow-wrap:anywhere]">
                    {model.data.auditName}
                  </bdi>
                  <ArrowUpRight
                    aria-hidden
                    className="text-muted-foreground group-hover/title:text-foreground size-4 shrink-0"
                  />
                </Link>
              ) : (
                model.data.auditName
              )}
            </h1>
          ) : (
            // A workspace without a name still opens with the page's one h1.
            <h1 className="sr-only">{t("title")}</h1>
          )}
          {/* One page in view: its URL says more than a count. */}
          <div className="min-w-0 empty:hidden sm:ms-2">
            {pagePicker ? (
              // Both narrow the view, so they stand on one line.
              <div className="flex flex-wrap items-center gap-x-4">
                <SeoPagePicker model={model} />
                {datesButton}
              </div>
            ) : null}
            {homeTitle ? null : scopePage ? (
              <SeoPageLink url={scopePage.url} />
            ) : pagePicker ? null : (
              <p className="text-muted-foreground text-sm">
                {t("pages.count", { count: model.data.scope.pageIds.length })}
              </p>
            )}
          </div>
        </div>
        {/* Find on this page has no row of its own: its field opens from here. */}
        <div className="ms-auto flex flex-wrap items-center justify-end gap-x-1 gap-y-2">
          {/* The field opens in the icon's place; the icon stays focusable (sr-only), so Escape can return to it. */}
          <div className="group/find flex items-center">
            <div ref={findSlot} className="contents" />
            <ProjectFindButton
              label={tSearch("find")}
              className="md:inline-flex group-has-[input:not(:placeholder-shown)]/find:sr-only group-has-[[data-page-search-toolbar]:focus-within]/find:sr-only"
            />
          </div>
          {actions}
          <SeoWorkspaceMenu
            listProjectId={listProjectId}
            versions={versions}
            key={model.viewerKey}
            model={model}
            unavailable={unavailable}
          />
        </div>
      </div>
      {/* One group of notices; it takes no room when none shows. */}
      <div className="space-y-2 empty:hidden">
        {model.filters.tab !== "agent" &&
        model.statisticsSync.state === "loading" ? (
          <p role="status" className="text-muted-foreground text-sm">
            {/* With saved figures in view a read brings new ones: it refreshes, and the saved figures stay. */}
            {savedSeoStatistics(model.data.metrics)
              ? t("agent.refreshingAgain")
              : t("agent.refreshing")}
          </p>
        ) : model.filters.tab !== "agent" &&
          model.statisticsSync.state === "failed" ? (
          <div role="alert" className="space-y-2 text-sm">
            <p className="text-destructive">{t("agent.refreshFailed")}</p>
            <Button
              size="sm"
              variant="outline"
              onClick={model.statisticsSync.retry}
            >
              {t("retry")}
            </Button>
          </div>
        ) : null}
        {historyNotice ? (
          <p
            role="status"
            className="text-muted-foreground flex items-start gap-2 text-sm"
          >
            <Info className="mt-0.5 size-4 shrink-0" />
            {t("historyLimited", { limit: model.data.history.limit })}
          </p>
        ) : null}
        {readOnlyNotice ? (
          <p className="text-muted-foreground flex items-start gap-2 text-sm">
            <Eye className="mt-0.5 size-4 shrink-0" />
            {t("readOnly")}
          </p>
        ) : null}
      </div>
    </>
  );
}
