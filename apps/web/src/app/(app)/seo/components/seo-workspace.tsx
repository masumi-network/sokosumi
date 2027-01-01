"use client";

import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { usePreloadWhenIdle } from "@sokosumi/lazy-chunk";
import {
  Activity,
  Binoculars,
  Bot,
  ChartLine,
  ChevronDown,
  ListChecks,
  ListOrdered,
  type LucideIcon,
  RotateCw,
  Settings2,
} from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { type ReactNode, useId, useRef, useState } from "react";
import { toast } from "sonner";
import {
  seoClientReadNeedsPage,
  seoLoadErrorStatus,
  seoLoadRecovery,
} from "@/app/seo/seo-load-error-model";
import { SEO_TABS, type SeoTab } from "@/app/seo/seo-query";
import { ChunkBoundary } from "@/components/lazy-chunk";
import { Button } from "@/components/ui/button";
import { HOLDER_CLASS } from "@/components/ui/holder-surface";
import {
  SEGMENTED_TAB_TRIGGER_CLASS_NAME,
  SEGMENTED_TABS_LIST_CLASS_NAME,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/components/ui/tabs";
import { useScrollChildIntoViewX } from "@/hooks/effects/use-scroll-child-into-view-x";
import { useSeoStickyTabsScrollPadding } from "@/hooks/effects/use-seo-ask-button-toast-offset";
import { useSeoNavigationFocus } from "@/hooks/effects/use-seo-navigation-focus";
import { cn } from "@/lib/utils";
import { seoIndexHref } from "../seo-href";
import { useSeoFixesQueue } from "./seo-action-counts";
import type { SeoAdvancedView } from "./seo-advanced-model";
import { SeoAgentHome } from "./seo-agent-home";
import { SeoAskButton } from "./seo-ask-button";
import { SeoChatPanel } from "./seo-chat-panel";
import { SeoPageError } from "./seo-page-error";
import { seoReportVersions } from "./seo-report-files-model";
import { SeoRunButton } from "./seo-run-button";
import { SeoRunDatesButton } from "./seo-run-dates-button";
import { SeoRuns } from "./seo-runs";
import { seoRunDays, seoRunsRow } from "./seo-runs-model";
import {
  SeoDateFilterButton,
  SeoScopeBar,
  seoScopeControls,
  useSeoDateFields,
} from "./seo-scope-bar";
import {
  SEO_DISPATCH_PAUSED_ID,
  seoCheckRunning,
  seoRunAction,
} from "./seo-setup-model";
import { SeoEmpty, SeoTabSkeleton, SeoTooltip } from "./seo-shared";
import { seoChannelLabel } from "./seo-traffic-model";
import {
  isSeoEditDialog,
  preloadOnControlIntent,
  preloadSeoTab,
  preloadSeoTabsInTurn,
  SEO_DIALOG_CHUNK,
  SEO_TAB_CHUNKS,
  SeoActions,
  SeoAnalysisDialog,
  SeoBriefDialog,
  SeoCompetitorsTab,
  SeoEditDialog,
  SeoImproveDialog,
  SeoPageChangeDialog,
  SeoRankings,
  SeoSiteHealthTab,
  SeoStatisticsDialog,
  SeoTraffic,
} from "./seo-workspace-chunks";
import { SeoWorkspaceHeader } from "./seo-workspace-header";
import { useSelectedSeoPlan } from "./use-selected-seo-plan";
import { SEO_FILTER_RESETS } from "./use-seo-filters";
import { useSeoWorkspace } from "./use-seo-workspace";

const SEO_TAB_ICONS: Record<SeoTab, LucideIcon> = {
  agent: Bot,
  actions: ListChecks,
  traffic: ChartLine,
  keywords: ListOrdered,
  competitors: Binoculars,
  health: Activity,
};

/**
 * The picture of a tab. A phone has no room for it: tabs fill the row. All tabs look the same: the brand
 * colour is for the floating button that opens the agent's chat.
 */
function TabIcon({ tab }: { tab: SeoTab }) {
  const Icon = SEO_TAB_ICONS[tab];
  return <Icon className="size-4 max-sm:hidden" />;
}

export function SeoWorkspace({
  workspace,
  listProjectId = null,
  githubSuggestion,
}: {
  githubSuggestion?: ReactNode;
  listProjectId?: string | null;
  workspace: ProjectSeoWorkspace;
}) {
  const locale = useLocale();
  const t = useTranslations("App.Seo");
  const tError = useTranslations("Components.DefaultErrorBoundary");
  const model = useSeoWorkspace(workspace);
  usePreloadWhenIdle(preloadSeoTabsInTurn);
  const setup = model.setup;
  const selectedPlan = useSelectedSeoPlan(model);
  // One count with the Fixes & actions sub-tab and the queue's All chip.
  const actionsBadgeCount = useSeoFixesQueue(model, selectedPlan.report).total;
  const actionsBadgeId = useId();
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
  const [healthJump, setHealthJump] = useState<{
    view: SeoAdvancedView;
    runId?: string;
  } | null>(null);
  const openSiteHealth = (target: SeoAdvancedView, runId?: string) => {
    setHealthJump({ view: target, runId });
    void model.setFilters({ tab: "health" });
  };
  // Menu items live in a portal and unmount before the check dialog closes.
  const runOpener = useRef<HTMLElement | null>(null);
  // The tab bar scrolls sideways on a phone; keep the open tab in view.
  const tabBar = useRef<HTMLDivElement>(null);
  const activeTab = model.filters.tab;
  useSeoNavigationFocus(
    runOpener,
    tabBar,
    Boolean(model.dialog),
    activeTab,
    model.loadingScope,
  );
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
  const editDialog = isSeoEditDialog(model.dialog);
  const tabChunk = (tab: SeoTab, children: ReactNode) => (
    <ChunkBoundary
      boundaryName="seo-tab"
      chunks={SEO_TAB_CHUNKS[tab]}
      loading={<SeoTabSkeleton />}
    >
      {children}
    </ChunkBoundary>
  );
  const versions =
    model.invalidDates || model.updating
      ? []
      : seoReportVersions(model.data, model.filters);
  const unavailable = model.loadingScope || model.invalidDates;
  const githubInAgent = activeTab === "agent" && !unavailable;
  const inlineChatActive =
    activeTab === "agent" &&
    !setup &&
    !unavailable &&
    Boolean(model.data.auditId);
  // Clear floating sheet visibility whenever inline chat owns the Agent tab so switching tabs later never reopens it.
  if (inlineChatActive && model.chatOpen) {
    model.setChatOpen(false);
  }
  // A page the site crawl names opens the Audit's checks of that page. Another page reads afresh, so the Actions
  // unmount under a skeleton: the focus and the scroll move to them once the read of that page is in.
  const actionsPanel = useRef<HTMLDivElement | null>(null);
  const pickedPage = useRef<string | null>(null);
  const showActions = (panel: HTMLElement) => {
    panel.focus({ preventScroll: true });
    panel.scrollIntoView({ block: "start" });
  };
  const openPage = (pageId: string) => {
    // The page in view already on Actions: its read stays, so nothing renders again to move the focus.
    if (
      activeTab === "actions" &&
      pageId === model.filters.pageId &&
      !model.filters.focus &&
      !model.filters.category &&
      !model.filters.actionsPage &&
      model.filters.actions !== "promotion" &&
      actionsPanel.current
    ) {
      showActions(actionsPanel.current);
      return;
    }
    pickedPage.current = pageId;
    void model.setFilters({
      ...SEO_FILTER_RESETS.actions,
      actions: "fixes",
      pageId,
      scopeId: null,
    });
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
  const showingPageError =
    model.result.isError &&
    (model.loadingScope || seoLoadRecovery({ status: loadStatus }).contextual);
  useSeoStickyTabsScrollPadding(!showingPageError && !model.waitingForContext);
  if (showingPageError)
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
  // Setup owns the first run action until submission. Once accepted, the header keeps its run and schedule menu.
  const runAudit =
    model.waitingForGoogle ||
    (model.filters.tab === "agent" && setup && setup.check !== "running")
      ? null
      : seoRunAction(model.data);
  // While the pages load or the dates are wrong, no dialog opens.
  const runReady = Boolean(runAudit?.ready) && !unavailable;
  // The card of the checks over the tabs: the run, or the line of checks, or both.
  const checksCard = runsRow || runAudit !== null;
  // During setup the card on the agent tab says this on its check step. It stands in the checks card, under the run
  // it explains.
  const pausedNotice =
    !unavailable &&
    model.data.availableActions.canEdit &&
    model.data.scope.pageIds.length > 0 &&
    !canRequestAnalysis &&
    !(model.filters.tab === "agent" && setup);
  return (
    // Phone buttons and fields are at least 40 px tall; the tab row keeps its 36 px bar.
    // Reaching for any control warms the dialog chunks.
    <div
      onFocusCapture={(event) => {
        if (event.currentTarget.contains(event.target))
          runOpener.current = event.target;
      }}
      onPointerDownCapture={(event) => {
        if (
          event.target instanceof Element &&
          event.currentTarget.contains(event.target)
        ) {
          const trigger = event.target.closest<HTMLElement>(
            "button, a[href], summary, input",
          );
          if (trigger) runOpener.current = trigger;
        }
      }}
      onPointerOver={preloadOnControlIntent}
      onTouchStart={preloadOnControlIntent}
      onFocus={preloadOnControlIntent}
      className={cn(
        "space-y-6 [&_details[open]>:not(summary)]:content-rise max-sm:[&_[data-slot=button]]:min-h-10 max-sm:[&_[data-slot=dropdown-menu-trigger]]:min-h-10 max-sm:[&_[data-slot=input]]:min-h-10 max-sm:[&_[data-slot=select-trigger]]:min-h-10",
      )}
    >
      {model.addedId && !model.setupGoalPageId && model.setupGoalSuggestion && (
        <button
          type="button"
          className="self-start text-sm underline underline-offset-2"
          onClick={() => model.setDialog("brief")}
        >
          {t("setup.goal.reviewAdded")}
        </button>
      )}
      <SeoWorkspaceHeader
        model={model}
        listProjectId={listProjectId}
        // The Agent tab holds it over its Analytics notice; every other view keeps it under the header.
        githubSuggestion={githubInAgent ? null : githubSuggestion}
        versions={versions}
        unavailable={unavailable}
        pagePicker={Boolean(pagePicker)}
        datesButton={
          controls.dates && !dateFields.open && !runsRow ? (
            // Its fields open in the filter block under the tabs.
            <SeoDateFilterButton
              dateFields={dateFields}
              onReveal={() => setFiltersOpen(true)}
            />
          ) : null
        }
        actions={
          <>
            {runsRow ? <SeoRunDatesButton model={model} /> : null}
            {runAudit ? (
              <SeoRunButton
                model={model}
                run={runAudit}
                onAdvanced={() => openSiteHealth("checks")}
                ready={runReady}
                unavailable={unavailable}
                // The last line of the checks card says checks are off.
                describedBy={
                  canRequestAnalysis || unavailable
                    ? undefined
                    : SEO_DISPATCH_PAUSED_ID
                }
              />
            ) : null}
          </>
        }
        checksCard={checksCard}
      />
      {model.result.isError ? (
        <div role="alert" className="space-y-2">
          <p className="text-destructive text-sm">{t("refreshFailed")}</p>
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
          if (tab === "agent" && model.chatOpen) model.setChatOpen(false);
          void model.setFilters({ tab: tab as SeoTab });
        }}
        className="gap-4"
      >
        <SeoRuns
          model={model}
          shown={runsRow}
          onCompare={(id) => openSiteHealth("compare", id)}
          notice={
            pausedNotice
              ? { id: SEO_DISPATCH_PAUSED_ID, text: t("dispatchPaused") }
              : undefined
          }
        />
        <div
          data-seo-sticky-tabs
          // On a phone the tabs scroll horizontally. Keep the active label fully legible. Under the checks card the tab gap and this room make 20 px, the room over the card;
          // a phone keeps the 16 px gap. The row stays in reach on long tabs: `main` is the scroller, and on a
          // phone its padding edge sits 1rem below the fixed header, so -top-4 docks the row flush under it.
          // A desktop docks it 1rem higher too, and its own 1rem of top padding (cancelled by the margin in the flow)
          // fills the strip of `main` padding above it: no text shows through over the tabs while it scrolls.
          className={cn(
            "bg-background sticky -top-4 z-20 flex w-full items-center gap-2 md:pt-4",
            checksCard ? "sm:mt-1 md:-mt-3" : "md:-mt-4",
          )}
        >
          <div
            ref={tabBar}
            className="app-scrollbar min-w-0 flex-1 overflow-x-auto max-sm:[scrollbar-width:none] max-sm:scroll-px-6"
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
                  aria-describedby={
                    tab === "actions" && !unavailable && actionsBadgeCount > 0
                      ? actionsBadgeId
                      : undefined
                  }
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
                  {tab === "actions" &&
                  !unavailable &&
                  actionsBadgeCount > 0 ? (
                    <SeoTooltip
                      nested
                      content={t("tooltips.actionsTabBadge", {
                        count: actionsBadgeCount,
                      })}
                    >
                      <span
                        aria-hidden="true"
                        data-testid="seo-actions-tab-count"
                        className="bg-border text-foreground rounded-full px-1.5 text-2xs font-medium tabular-nums"
                      >
                        {actionsBadgeCount}
                      </span>
                    </SeoTooltip>
                  ) : null}
                </TabsTrigger>
              ))}
            </TabsList>
          </div>
          {model.data.auditId && !inlineChatActive ? (
            <SeoAskButton model={model} />
          ) : null}
          {/* The tab keeps its name; a screen reader reads the count as its description. Outside the tab, so its
              text is no part of the tab's own. */}
          {!unavailable && actionsBadgeCount > 0 ? (
            <span id={actionsBadgeId} hidden>
              {t("tooltips.actionsTabBadge", {
                count: actionsBadgeCount,
              })}
            </span>
          ) : null}
        </div>
        {locale !== "en" &&
        !unavailable &&
        model.data.observations.length > 0 ? (
          <p className="text-muted-foreground text-xs">{t("reportLanguage")}</p>
        ) : null}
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
            <div className={HOLDER_CLASS}>
              <SeoEmpty title={t("errorTitle")} body={t("errorBody")} />
            </div>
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
              <SeoAgentHome
                onCompare={() => openSiteHealth("compare")}
                model={model}
                githubSuggestion={githubInAgent ? githubSuggestion : null}
              />
            </TabsContent>
            {/* A tab whose chunk is still on its way shows the loading shape of a tab. */}
            <TabsContent value="traffic" className="stagger">
              {tabChunk("traffic", <SeoTraffic model={model} />)}
            </TabsContent>
            <TabsContent value="keywords" className="stagger space-y-6">
              {tabChunk("keywords", <SeoRankings model={model} />)}
            </TabsContent>
            <TabsContent value="competitors" className="stagger space-y-6">
              {tabChunk("competitors", <SeoCompetitorsTab model={model} />)}
            </TabsContent>
            {/* Actions owns Fixes & actions and Promotion. Its scroll margin clears the sticky tab row (40 to 44 px). */}
            <TabsContent
              ref={holdActionsPanel}
              value="actions"
              className="stagger focus-visible:outline-ring scroll-mt-14 space-y-6 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-4"
            >
              {tabChunk(
                "actions",
                <SeoActions model={model} onOpenSiteHealth={openSiteHealth} />,
              )}
            </TabsContent>
            {/* Advanced holds the expert sub tabs: Crawl, Speed, Indexing, Pages and Content. */}
            <TabsContent value="health" className="stagger space-y-6">
              {tabChunk(
                "health",
                <SeoSiteHealthTab
                  model={model}
                  openPage={openPage}
                  jumpTarget={healthJump?.view}
                  compareRunId={healthJump?.runId}
                  onJumpHandled={() => setHealthJump(null)}
                />,
              )}
            </TabsContent>
          </div>
        )}
      </Tabs>
      {model.data.auditId && !inlineChatActive ? (
        <SeoChatPanel model={model} />
      ) : null}
      {!unavailable ? (
        // A dialog opens once its chunk is in; the page around it stays as it is. A dialog that fails (its chunk
        // did not load) closes with a notice, and the next open loads its chunk again.
        <ChunkBoundary
          key={model.dialog ?? ""}
          boundaryName="seo-dialog"
          chunks={model.dialog ? [SEO_DIALOG_CHUNK[model.dialog]] : []}
          loading={null}
          fallback={null}
          onError={() => {
            toast.error(tError("error"));
            model.setDialog(null);
          }}
        >
          {model.dialog === "brief" ? (
            <SeoBriefDialog key={model.viewerKey} model={model} />
          ) : null}
          {editDialog ? <SeoEditDialog key={dialogKey} model={model} /> : null}
          {model.dialog === "analysis" || model.dialog === "monitor" ? (
            <SeoAnalysisDialog
              key={`${dialogKey}:${model.setupScopeKey}`}
              model={model}
              monitor={model.dialog === "monitor"}
              onCloseAutoFocus={(event) => {
                if (
                  !runOpener.current?.isConnected ||
                  document.querySelector(
                    '[data-slot="dialog-content"][data-state="open"]',
                  )
                )
                  return;
                event.preventDefault();
                runOpener.current.focus();
              }}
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
        </ChunkBoundary>
      ) : null}
    </div>
  );
}
