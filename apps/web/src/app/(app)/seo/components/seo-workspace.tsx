"use client";

import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import {
  ArrowUpRight,
  Bot,
  ChartLine,
  ChevronDown,
  ChevronLeft,
  Eye,
  Info,
  ListChecks,
  ListOrdered,
  type LucideIcon,
  RotateCw,
  Settings2,
} from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Suspense, useRef, useState } from "react";
import { toast } from "sonner";
import {
  seoClientReadNeedsPage,
  seoLoadErrorStatus,
  seoLoadRecovery,
} from "@/app/seo/seo-load-error-model";
import { SEO_TABS, type SeoTab } from "@/app/seo/seo-query";
import DefaultErrorBoundary from "@/components/default-error-boundary";
import { lazyChunk } from "@/components/lazy-chunk";
import { Button } from "@/components/ui/button";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
} from "@/components/ui/holder-surface";
import { Skeleton } from "@/components/ui/skeleton";
import {
  SEGMENTED_TAB_TRIGGER_CLASS_NAME,
  SEGMENTED_TABS_LIST_CLASS_NAME,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/components/ui/tabs";
import { usePreloadWhenIdle } from "@/hooks/effects/use-preload-when-idle";
import { useScrollChildIntoViewX } from "@/hooks/effects/use-scroll-child-into-view-x";
import { cn } from "@/lib/utils";
import { seoIndexHref } from "../seo-href";
import { SeoAgentHome } from "./seo-agent-home";
import { SeoAskButton } from "./seo-ask-button";
import { seoAuditNameIsHome } from "./seo-audit-name";
import { SeoChatPanel } from "./seo-chat-panel";
import { SeoPageError } from "./seo-page-error";
import { seoReportVersions } from "./seo-report-files-model";
import { SeoRunButton } from "./seo-run-button";
import { SeoRuns } from "./seo-runs";
import { seoRunDays, seoRunsRow } from "./seo-runs-model";
import {
  SeoDateFilterButton,
  SeoPagePicker,
  SeoScopeBar,
  seoScopeControls,
  useSeoDateFields,
} from "./seo-scope-bar";
import { seoCheckRunning, seoRunAction } from "./seo-setup-model";
import { SeoEmpty, SeoPageLink } from "./seo-shared";
import { savedSeoStatistics } from "./seo-statistics-model";
import { seoChannelLabel } from "./seo-traffic-model";
import { SeoWorkspaceMenu } from "./seo-workspace-menu";
import { type SeoDialog, useSeoWorkspace } from "./use-seo-workspace";

// The Agent tab is the default view and stays in this chunk. The other tabs and every dialog load on their own
// chunks: a tab named in the URL still renders on the server and preloads its chunk, the rest warm once the page
// is idle, or when the reader points at a tab.
// Each `dynamic` keeps its `import()` inline, where Next reads it to preload a server-rendered view's chunk.
const traffic = lazyChunk(
  dynamic(() => import("./seo-traffic").then((module) => module.SeoTraffic)),
  () => import("./seo-traffic").then((module) => module.SeoTraffic),
);
const rankings = lazyChunk(
  dynamic(() => import("./seo-rankings").then((module) => module.SeoRankings)),
  () => import("./seo-rankings").then((module) => module.SeoRankings),
);
const actions = lazyChunk(
  dynamic(() => import("./seo-actions").then((module) => module.SeoActions)),
  () => import("./seo-actions").then((module) => module.SeoActions),
);
const health = lazyChunk(
  dynamic(() => import("./seo-overview").then((module) => module.SeoHealth)),
  () => import("./seo-overview").then((module) => module.SeoHealth),
);
const briefDialog = lazyChunk(
  dynamic(() =>
    import("./seo-brief-dialog").then((module) => module.SeoBriefDialog),
  ),
  () => import("./seo-brief-dialog").then((module) => module.SeoBriefDialog),
);
const editDialog = lazyChunk(
  dynamic(() =>
    import("./seo-edit-dialog").then((module) => module.SeoEditDialog),
  ),
  () => import("./seo-edit-dialog").then((module) => module.SeoEditDialog),
);
const analysisDialog = lazyChunk(
  dynamic(() =>
    import("./seo-analysis-dialog").then((module) => module.SeoAnalysisDialog),
  ),
  () =>
    import("./seo-analysis-dialog").then((module) => module.SeoAnalysisDialog),
);
const pageChangeDialog = lazyChunk(
  dynamic(() =>
    import("./seo-page-change-dialog").then(
      (module) => module.SeoPageChangeDialog,
    ),
  ),
  () =>
    import("./seo-page-change-dialog").then(
      (module) => module.SeoPageChangeDialog,
    ),
);
const statisticsDialog = lazyChunk(
  dynamic(() =>
    import("./seo-statistics-dialog").then(
      (module) => module.SeoStatisticsDialog,
    ),
  ),
  () =>
    import("./seo-statistics-dialog").then(
      (module) => module.SeoStatisticsDialog,
    ),
);
const improveDialog = lazyChunk(
  dynamic(() =>
    import("./seo-improve").then((module) => module.SeoImproveDialog),
  ),
  () => import("./seo-improve").then((module) => module.SeoImproveDialog),
);
const SeoTraffic = traffic.Component;
const SeoRankings = rankings.Component;
const SeoActions = actions.Component;
const SeoHealth = health.Component;
const SeoBriefDialog = briefDialog.Component;
const SeoEditDialog = editDialog.Component;
const SeoAnalysisDialog = analysisDialog.Component;
const SeoPageChangeDialog = pageChangeDialog.Component;
const SeoStatisticsDialog = statisticsDialog.Component;
const SeoImproveDialog = improveDialog.Component;

const SEO_TAB_CHUNKS = {
  agent: [],
  traffic: [traffic],
  rankings: [rankings],
  actions: [actions, health],
} satisfies Record<SeoTab, { preload: () => unknown; retry: () => void }[]>;
const SEO_DIALOG_CHUNKS = [
  briefDialog,
  editDialog,
  analysisDialog,
  pageChangeDialog,
  statisticsDialog,
  improveDialog,
];

function preloadSeoTab(tab: SeoTab) {
  for (const chunk of SEO_TAB_CHUNKS[tab]) void chunk.preload();
}

function retrySeoTab(tab: SeoTab) {
  for (const chunk of SEO_TAB_CHUNKS[tab]) chunk.retry();
}

/** Idle time warms the other tabs, one chunk after another, so the warm-up never crowds the reader's first tap. */
async function preloadSeoTabsInTurn() {
  for (const tab of SEO_TABS)
    for (const chunk of SEO_TAB_CHUNKS[tab]) await chunk.preload();
}

const SEO_DIALOG_CHUNK: Record<
  NonNullable<SeoDialog>,
  (typeof SEO_DIALOG_CHUNKS)[number]
> = {
  brief: briefDialog,
  page: editDialog,
  scope: editDialog,
  edit_scope: editDialog,
  keyword: editDialog,
  edit_keyword: editDialog,
  competitor: editDialog,
  analysis: analysisDialog,
  monitor: analysisDialog,
  page_change: pageChangeDialog,
  statistics: statisticsDialog,
  improve: improveDialog,
};

let seoDialogsPreloaded = false;
/** A reader reaching for a control may open a dialog: its chunks load then, one after another, once a page. */
async function preloadSeoDialogs() {
  if (seoDialogsPreloaded) return;
  seoDialogsPreloaded = true;
  for (const chunk of SEO_DIALOG_CHUNKS) await chunk.preload();
}

const SEO_CONTROL_SELECTOR = "button, a, [role=menuitem], [role=tab]";

/** Pointer, touch or focus on any control of the workspace (its menus too: React events cross portals). */
function preloadOnControlIntent(event: { target: EventTarget }) {
  if (
    event.target instanceof Element &&
    event.target.closest(SEO_CONTROL_SELECTOR)
  )
    void preloadSeoDialogs();
}

/** A load faster than this shows no skeleton at all. */
const SKELETON_DELAY_MS = 150;
const SKELETON_ROWS = ["first", "second"] as const;

/** The notice that says checks are off; the run of the checks card points to it. */
const SEO_DISPATCH_PAUSED_ID = "seo-dispatch-paused";
const SEO_TAB_ICONS: Record<SeoTab, LucideIcon> = {
  agent: Bot,
  actions: ListChecks,
  traffic: ChartLine,
  rankings: ListOrdered,
};

/**
 * The picture of a tab. A phone has no room for it: four tabs fill the row. All tabs look the same: the brand
 * colour is for the floating button that opens the agent's chat.
 */
function TabIcon({ tab }: { tab: SeoTab }) {
  const Icon = SEO_TAB_ICONS[tab];
  return <Icon className="size-4 max-sm:hidden" />;
}

/**
 * The shape of a tab: a panel of white cards. The bones sit inside the cards, because a bone on the panel has the
 * panel's own colour. The short fade keeps a fast load from flashing it.
 */
function SeoTabSkeleton() {
  const t = useTranslations("App.Seo");
  return (
    <div
      role="status"
      className={cn(HOLDER_CLASS, "content-in space-y-3")}
      style={{ animationDelay: `${SKELETON_DELAY_MS}ms` }}
    >
      <span className="sr-only">{t("loading")}</span>
      <Skeleton className="mx-2 mt-1 h-4 w-24" />
      <div className={cn(HOLDER_ITEM_CLASS, "space-y-3 p-4")}>
        <Skeleton className="h-6 w-48 max-w-full" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-2/3" />
      </div>
      {SKELETON_ROWS.map((row) => (
        <div
          key={row}
          className={cn(HOLDER_ITEM_CLASS, "flex items-center gap-3 p-4")}
        >
          <Skeleton className="size-8 shrink-0 rounded-full" />
          <Skeleton className="h-4 w-2/3" />
        </div>
      ))}
    </div>
  );
}

export function SeoWorkspace({
  workspace,
  listProjectId = null,
}: {
  listProjectId?: string | null;
  workspace: ProjectSeoWorkspace;
}) {
  const t = useTranslations("App.Seo");
  const tError = useTranslations("Components.DefaultErrorBoundary");
  const model = useSeoWorkspace(workspace);
  usePreloadWhenIdle(preloadSeoTabsInTurn);
  const setup = model.setup;
  // Phones show the agent first; pages and filters open on demand (always open from md up).
  // With only the date filter left, its own button is enough and needs no fold.
  const controls = seoScopeControls(model);
  // The page picker stands in the header line of every tab. An empty Traffic tab keeps it: statistics can
  // exist for one page while the view of all pages has none.
  const pagePicker = controls.pages;
  const foldFilters = controls.channel;
  const editScope = Boolean(
    model.data.scope.id && model.data.availableActions.canEdit,
  );
  const runDays = seoRunDays(model.data, model.filters);
  const picked = runDays.picked;
  // The timeline of runs holds the date filter: both choose the time the page shows.
  const runsRow = seoRunsRow(runDays.days, seoCheckRunning(model.data));
  const dateFields = useSeoDateFields({
    filters: model.filters,
    dates: controls.dates,
    picked,
  });
  // An empty filter block would still add a gap under the header.
  // With a page picker the closed date filter stands beside it, in the header line. Without one it stays under
  // the tabs: one line more in the header of the dated tabs only would move the tab row from tab to tab.
  const showFilters =
    foldFilters ||
    (!runsRow && ((controls.dates && !pagePicker) || dateFields.open)) ||
    editScope;
  const [filtersOpen, setFiltersOpen] = useState(
    Boolean(model.filters.from || model.filters.to) && !picked,
  );
  // The tab bar scrolls sideways on a phone; keep the open tab in view.
  const tabBar = useRef<HTMLDivElement>(null);
  const activeTab = model.filters.tab;
  // Scroll the bar only; scrolling the tab into view could move the page.
  useScrollChildIntoViewX(
    tabBar,
    () =>
      tabBar.current?.querySelector<HTMLElement>(
        `[role="tab"][data-state="active"]`,
      ),
    activeTab,
  );
  const dialogKey = `${model.viewerKey}:${model.dialog}:${model.filters.pageId ?? ""}:${model.filters.scopeId ?? ""}:${model.editingKeyword?.id ?? ""}:${model.keywordDraft?.keyword ?? ""}`;
  const editDialog =
    model.dialog === "page" ||
    model.dialog === "scope" ||
    model.dialog === "edit_scope" ||
    model.dialog === "keyword" ||
    model.dialog === "edit_keyword" ||
    model.dialog === "competitor";
  const versions =
    model.invalidDates || model.updating
      ? []
      : seoReportVersions(model.data, model.filters);
  const unavailable = model.loadingScope || model.invalidDates;
  // A page the site crawl names opens the Audit's checks of that page. Another page reads afresh, so the Actions
  // unmount under a skeleton: the focus and the scroll move to them once the read of that page is in.
  const actionsPanel = useRef<HTMLDivElement | null>(null);
  const pickedPage = useRef<string | null>(null);
  const showActions = (panel: HTMLElement) => {
    panel.focus({ preventScroll: true });
    panel.scrollIntoView({ block: "start" });
  };
  const openPage = (pageId: string) => {
    // The page in view already: its read stays, so nothing renders again to move the focus.
    if (pageId === model.filters.pageId && actionsPanel.current) {
      showActions(actionsPanel.current);
      return;
    }
    pickedPage.current = pageId;
    void model.setFilters({ pageId, scopeId: null });
  };
  // A new function each render on purpose: React calls it again after each render, so the pick lands with its read.
  const holdActionsPanel = (panel: HTMLDivElement | null) => {
    actionsPanel.current = panel;
    if (
      !panel ||
      pickedPage.current === null ||
      pickedPage.current !== model.filters.pageId ||
      model.updating
    )
      return;
    pickedPage.current = null;
    // The reader moved on while the page loaded: the focus stays where they put it.
    const focused = document.activeElement;
    if (focused && focused !== document.body && !panel.contains(focused))
      return;
    showActions(panel);
  };
  const loadStatus = seoLoadErrorStatus(model.result.error);
  if (
    model.result.isError &&
    (model.loadingScope || seoLoadRecovery({ status: loadStatus }).contextual)
  )
    return (
      <SeoPageError
        resetHref={seoIndexHref(listProjectId)}
        listProjectId={listProjectId}
        status={loadStatus}
        owner={model.owner}
        hasSelection={Boolean(model.filters.pageId || model.filters.scopeId)}
        askPage={seoClientReadNeedsPage(model.owner, loadStatus)}
        onRetry={() => {
          void model.result.refetch();
        }}
      />
    );
  if (model.waitingForContext)
    return (
      <p
        role="status"
        className="py-8 text-center text-muted-foreground text-sm"
      >
        {t("loading")}
      </p>
    );
  const { canRequestAnalysis } = model.data.availableActions;
  // Setup owns the first run action until submission. Once accepted, the header keeps its disabled run and schedule menu.
  const runAudit =
    model.waitingForGoogle ||
    (model.filters.tab === "agent" && setup && setup.check !== "running")
      ? null
      : seoRunAction(model.data);
  // While the pages load or the dates are wrong, no dialog opens.
  const runReady = Boolean(runAudit?.ready) && !unavailable;
  // The card of the checks over the tabs: the run, or the line of checks, or both.
  const checksCard = runsRow || runAudit !== null;
  // The notices under the header; any of them keeps the full room over the timeline.
  const historyNotice = !unavailable && model.data.history.limited;
  // During setup the card on the agent tab says this on its check step.
  const pausedNotice =
    !unavailable &&
    model.data.availableActions.canEdit &&
    model.data.scope.pageIds.length > 0 &&
    !canRequestAnalysis &&
    !(model.filters.tab === "agent" && setup);
  const readOnlyNotice = !model.data.availableActions.canEdit;
  const noticeShown =
    historyNotice ||
    pausedNotice ||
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
    // Phone buttons and fields are at least 40 px tall; the tab row keeps its 36 px bar.
    // The space under the last row keeps it clear of the floating button.
    // Reaching for any control warms the dialog chunks.
    <div
      onPointerOver={preloadOnControlIntent}
      onTouchStart={preloadOnControlIntent}
      onFocus={preloadOnControlIntent}
      className="space-y-6 pb-16 [&_details[open]>:not(summary)]:content-rise max-sm:[&_[data-slot=button]]:min-h-10 max-sm:[&_[data-slot=dropdown-menu-trigger]]:min-h-10 max-sm:[&_[data-slot=input]]:min-h-10 max-sm:[&_[data-slot=select-trigger]]:min-h-10"
    >
      {/* The actions sit on the title row, centred to it, and the pages line has its own row under both: the
          header is as tall on every tab, on every screen. */}
      {/* The checks card stands as far under the header as the tabs stand under the card: 20 px, 16 px on a phone,
          where the room pushed the tabs down on every tab. A notice or an alert under the header keeps the full
          room. */}
      <div
        className={cn(
          "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1",
          checksCard &&
            !noticeShown &&
            !model.result.isError &&
            "mb-5 max-sm:mb-4",
        )}
      >
        <div className="contents">
          <Link
            href={seoIndexHref(listProjectId)}
            // A way back, not a link in a sentence: a chevron and quiet words, no underline. The chevron hangs
            // left, so the words start where the title starts.
            className="text-muted-foreground hover:text-foreground focus-visible:ring-ring hit-area -ms-1 col-span-2 mb-1 inline-flex w-fit items-center gap-0.5 justify-self-start rounded-sm text-sm transition-colors outline-none focus-visible:ring-2 max-sm:mb-1.5"
          >
            <ChevronLeft aria-hidden className="size-4" />
            {t("audits.all")}
          </Link>
          {model.data.auditName ? (
            <h2 className="col-start-1 min-w-0 text-xl font-semibold break-words">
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
            </h2>
          ) : null}
          {/* One page in view: its URL says more than a count. */}
          <div className="col-span-2 row-start-3 min-w-0 empty:hidden">
            {pagePicker ? (
              // Both narrow the view, so they stand on one line.
              <div className="flex flex-wrap items-center gap-x-4">
                <SeoPagePicker model={model} />
                {controls.dates && !dateFields.open && !runsRow ? (
                  // Its fields open in the filter block under the tabs.
                  <SeoDateFilterButton
                    dateFields={dateFields}
                    onReveal={() => setFiltersOpen(true)}
                  />
                ) : null}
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
        <div className="col-start-2 row-start-2 flex flex-nowrap gap-2">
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
        {pausedNotice ? (
          <p
            id={SEO_DISPATCH_PAUSED_ID}
            className="text-muted-foreground flex items-start gap-2 text-sm"
          >
            <Info className="mt-0.5 size-4 shrink-0" />
            {t("dispatchPaused")}
          </p>
        ) : null}
        {readOnlyNotice ? (
          <p className="text-muted-foreground flex items-start gap-2 text-sm">
            <Eye className="mt-0.5 size-4 shrink-0" />
            {t("readOnly")}
          </p>
        ) : null}
      </div>
      {model.result.isError ? (
        <div role="alert" className="space-y-2">
          <p className="text-sm">{t("refreshFailed")}</p>
          <Button
            variant="outline"
            size="sm"
            loading={model.result.isFetching}
            onClick={() => {
              void model.result.refetch();
            }}
          >
            <RotateCw />
            {t("retry")}
          </Button>
        </div>
      ) : null}
      <Tabs
        value={model.filters.tab}
        onValueChange={(tab) => {
          void model.setFilters({ tab: tab as SeoTab });
        }}
        className="gap-4"
      >
        <SeoRuns
          versions={versions}
          model={model}
          shown={runsRow}
          runButton={
            runAudit ? (
              <SeoRunButton
                model={model}
                run={runAudit}
                ready={runReady}
                unavailable={unavailable}
                // The notice under the header says checks are off.
                describedBy={
                  canRequestAnalysis || unavailable
                    ? undefined
                    : SEO_DISPATCH_PAUSED_ID
                }
              />
            ) : undefined
          }
        />
        <div
          ref={tabBar}
          // On a phone the tabs fill the row; a fifth tab still scrolls, without a scroll track. Under the checks
          // card the tab gap and this room make 20 px, the room over the card; a phone keeps the 16 px gap.
          className={cn(
            "app-scrollbar w-fit max-w-full overflow-x-auto max-sm:w-full max-sm:[scrollbar-width:none]",
            checksCard && "sm:mt-1",
          )}
        >
          <TabsList
            className={cn(
              SEGMENTED_TABS_LIST_CLASS_NAME,
              // Phone triggers are taller than the default list; a fixed list height would clip their focus ring.
              "w-max max-sm:h-auto max-sm:min-w-full",
            )}
          >
            {SEO_TABS.map((tab) => (
              <TabsTrigger
                key={tab}
                value={tab}
                // Warm the tab's chunk on the way to a click or a key press.
                onPointerEnter={() => preloadSeoTab(tab)}
                onTouchStart={() => preloadSeoTab(tab)}
                onFocus={() => preloadSeoTab(tab)}
                className={cn(
                  SEGMENTED_TAB_TRIGGER_CLASS_NAME,
                  "gap-1.5 max-sm:min-h-9 max-sm:flex-1 max-sm:px-1.5",
                )}
              >
                <TabIcon tab={tab} />
                {t(`tabs.${tab}`)}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        {/* Filters sit under the tabs, so the tab row stays put when a tab has none. */}
        {foldFilters ? (
          <Button
            variant="outline"
            size="sm"
            className="self-start md:hidden"
            aria-expanded={filtersOpen}
            aria-controls="seo-scope-filters"
            onClick={() => setFiltersOpen((open) => !open)}
          >
            {t("scopeFilters")}
            {model.filters.channel ? (
              <span className="text-muted-foreground">
                {t(seoChannelLabel(model.filters.channel))}
              </span>
            ) : null}
            <ChevronDown
              className={cn(
                "size-4 transition-transform duration-150 ease-out motion-reduce:transition-none",
                filtersOpen && "rotate-180",
              )}
              aria-hidden
            />
          </Button>
        ) : null}
        {showFilters ? (
          <div
            id="seo-scope-filters"
            className={cn(
              "space-y-3 md:block",
              filtersOpen || !foldFilters ? "block" : "hidden",
            )}
          >
            <SeoScopeBar
              model={model}
              dateFields={dateFields}
              dateButton={!pagePicker}
              dates={!runsRow}
            />
            {editScope ? (
              <Button
                variant="ghost"
                size="sm"
                disabled={unavailable}
                onClick={() => model.setDialog("edit_scope")}
              >
                <Settings2 className="size-4" />
                {t("editScope")}
              </Button>
            ) : null}
          </div>
        ) : null}
        {model.setupHistoryError ? (
          <div role="alert" className="space-y-2">
            <p className="text-destructive text-sm">
              {t("setup.historyUnavailable")}
            </p>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                void model.retrySetupHistory();
              }}
            >
              {t("retry")}
            </Button>
          </div>
        ) : null}
        {unavailable ? (
          model.result.isError ? (
            <SeoEmpty title={t("errorTitle")} body={t("errorBody")} />
          ) : model.invalidDates ? (
            <p
              role="status"
              className="text-muted-foreground py-8 text-center text-sm"
            >
              {t("invalidDates")}
            </p>
          ) : (
            <SeoTabSkeleton />
          )
        ) : (
          // While another day loads, the page in view dims: its numbers are of the day before the pick.
          <div
            aria-busy={model.updating || undefined}
            className={cn(
              "transition-opacity duration-200",
              model.updating && "opacity-60",
            )}
          >
            {/* Each tab comes in part by part when it opens. */}
            <TabsContent value="agent" className="stagger">
              <SeoAgentHome model={model} />
            </TabsContent>
            {/* A tab whose chunk is still on its way shows the loading shape of a tab. */}
            <TabsContent value="traffic" className="stagger">
              <DefaultErrorBoundary
                boundaryName="seo-tab"
                onRetry={() => retrySeoTab("traffic")}
              >
                <Suspense fallback={<SeoTabSkeleton />}>
                  <SeoTraffic model={model} />
                </Suspense>
              </DefaultErrorBoundary>
            </TabsContent>
            <TabsContent value="rankings" className="stagger space-y-6">
              <DefaultErrorBoundary
                boundaryName="seo-tab"
                onRetry={() => retrySeoTab("rankings")}
              >
                <Suspense fallback={<SeoTabSkeleton />}>
                  <SeoRankings model={model} />
                </Suspense>
              </DefaultErrorBoundary>
            </TabsContent>
            {/* What to do first, then what the checks found: the health of the site stands under its fixes. */}
            <TabsContent
              ref={holdActionsPanel}
              value="actions"
              className="stagger focus-visible:outline-ring scroll-mt-4 space-y-6 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-4"
            >
              <DefaultErrorBoundary
                boundaryName="seo-tab"
                onRetry={() => retrySeoTab("actions")}
              >
                <Suspense fallback={<SeoTabSkeleton />}>
                  <SeoActions model={model} openPage={openPage} />
                  <SeoHealth model={model} />
                </Suspense>
              </DefaultErrorBoundary>
            </TabsContent>
          </div>
        )}
      </Tabs>
      {model.data.auditId ? (
        <>
          <SeoAskButton model={model} />
          <SeoChatPanel model={model} />
        </>
      ) : null}
      {!unavailable ? (
        // A dialog opens once its chunk is in; the page around it stays as it is. A dialog that fails (its chunk
        // did not load) closes with a notice, and the next open loads its chunk again.
        <DefaultErrorBoundary
          key={model.dialog ?? ""}
          boundaryName="seo-dialog"
          fallback={null}
          onError={() => {
            if (model.dialog) SEO_DIALOG_CHUNK[model.dialog].retry();
            toast.error(tError("error"));
            model.setDialog(null);
          }}
        >
          <Suspense fallback={null}>
            {model.dialog === "brief" ? (
              <SeoBriefDialog key={model.viewerKey} model={model} />
            ) : null}
            {editDialog ? (
              <SeoEditDialog key={dialogKey} model={model} />
            ) : null}
            {model.dialog === "analysis" || model.dialog === "monitor" ? (
              <SeoAnalysisDialog
                key={`${dialogKey}:${model.setupScopeKey}`}
                model={model}
                monitor={model.dialog === "monitor"}
              />
            ) : null}
            {model.dialog === "page_change" ? (
              <SeoPageChangeDialog key={dialogKey} model={model} />
            ) : null}
            {model.dialog === "statistics" ? (
              <SeoStatisticsDialog
                key={dialogKey}
                model={model}
                source={model.statisticsSource}
              />
            ) : null}
            {model.dialog === "improve" ? (
              <SeoImproveDialog key={dialogKey} model={model} />
            ) : null}
          </Suspense>
        </DefaultErrorBoundary>
      ) : null}
    </div>
  );
}
