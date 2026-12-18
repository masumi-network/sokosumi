"use client";

import { type TaskSchedule, TaskScheduleState } from "@sokosumi/core-client";
import { CalendarSync, Plus } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { parseAsString, useQueryState } from "nuqs";
import { useOptimistic, useRef, useState, useTransition } from "react";
import {
  taskScheduleAssigneeId,
  taskSchedulePath,
} from "@/app/tasks/utils/task-schedule-view";
import {
  parseTaskScheduleStateFilter,
  TASK_SCHEDULE_STATE_PARAM,
} from "@/app/tasks/utils/task-schedules-filters";
import type { ProjectFilterOption } from "@/app/tasks/utils/tasks-filters";
import { PageSearchActions } from "@/components/page-search-actions";
import { PageSearchField } from "@/components/page-search-field";
import { Button } from "@/components/ui/button";
import { HOLDER_CLASS } from "@/components/ui/holder-surface";
import { ListGridViewSwitch } from "@/components/ui/list-grid-view-switch";
import {
  SEGMENTED_TAB_TRIGGER_CLASS_NAME,
  SEGMENTED_TABS_LIST_CLASS_NAME,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/components/ui/tabs";
import { useLoadWhenVisible } from "@/hooks/effects/use-load-when-visible";
import { useTaskSchedulesPagination } from "@/hooks/effects/use-task-schedules-pagination";
import { useTaskSchedulesShowAllFocus } from "@/hooks/effects/use-task-schedules-show-all-focus";
import type { CoworkerOption } from "@/lib/types/coworker";
import {
  type SchedulesViewMode,
  serializeSchedulesViewModeCookie,
} from "@/lib/ui-preferences/schedules-view-mode";
import { cn } from "@/lib/utils";
import { rankPageItems } from "@/lib/utils/page-search";
import { TaskScheduleDialog } from "./task-schedule-dialog";
import { TaskScheduleRow } from "./task-schedule-row";

const ALL_STATES = "all";

interface TaskSchedulesViewProps {
  defaultViewMode?: SchedulesViewMode;
  schedules: TaskSchedule[];
  nextCursor: string | null;
  /** What the other state tabs hold, sent only when the shown filter is empty. */
  otherStateCounts?: { state: TaskScheduleState; count: number }[];
  coworkerOptions: CoworkerOption[];
  assigneeDisplayOptions: CoworkerOption[];
  projectOptions: ProjectFilterOption[];
  selectedProjectId: string | null;
  selectedState: TaskScheduleState | null;
  canCreate: boolean;
  canCreatePrivate: boolean;
  /** Delete of a schedule with no Owner. Defaults closed. */
  canDeleteUnowned?: boolean;
}

/**
 * The Schedules page: every Task Schedule of the workspace, filtered by the
 * project switcher and by state.
 */
export function TaskSchedulesView({
  schedules,
  defaultViewMode = "list",
  nextCursor,
  otherStateCounts = [],
  coworkerOptions,
  assigneeDisplayOptions,
  projectOptions,
  selectedProjectId,
  selectedState,
  canCreate,
  canCreatePrivate,
  canDeleteUnowned = false,
}: TaskSchedulesViewProps) {
  const t = useTranslations("App.Tasks.Schedules");
  const formatter = useFormatter();
  const tSearch = useTranslations("App.PageSearch");
  const [query, setQuery] = useQueryState("q", parseAsString.withDefault(""));
  const searching = Boolean(query.trim());
  const [viewMode, setViewMode] = useState(defaultViewMode);
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const boundaryRef = useRef<HTMLDivElement | null>(null);
  const allTabRef = useRef<HTMLButtonElement | null>(null);
  // The filter is server state; show the pick until the navigation lands.
  const [shownState, setShownState] = useOptimistic(selectedState);
  const [isFiltering, startFiltering] = useTransition();

  const { armShowAllFocus, clearShowAllFocus } =
    useTaskSchedulesShowAllFocus(allTabRef);

  function handleStateChange(next: string): string {
    clearShowAllFocus();
    const params = new URLSearchParams(searchParams.toString());
    // Preserve the latest keystroke even if the shallow URL update is pending.
    if (query) params.set("q", query);
    else params.delete("q");
    const nextState = parseTaskScheduleStateFilter(next);
    if (nextState) {
      params.set(TASK_SCHEDULE_STATE_PARAM, nextState);
    } else {
      params.delete(TASK_SCHEDULE_STATE_PARAM);
    }
    const search = params.toString();
    const href = search ? `${pathname}?${search}` : pathname;
    startFiltering(() => {
      setShownState(nextState);
      router.replace(href);
    });
    return href;
  }

  function handleShowAll() {
    armShowAllFocus(handleStateChange(ALL_STATES));
  }

  const {
    loaded,
    nextCursor: additionalNextCursor,
    isRefreshing,
    isLoadingMore,
    hasFailed,
    handleScheduleChanged,
    handleLoadMore,
  } = useTaskSchedulesPagination({
    schedules,
    nextCursor,
    selectedProjectId,
    selectedState,
    searching,
    router,
  });

  // Search walks the remaining pages; the field spins until they are all in.
  const isSearchLoading =
    searching &&
    !hasFailed &&
    (Boolean(additionalNextCursor) || isLoadingMore || isRefreshing);

  const rows = rankPageItems(loaded, query, (schedule) => ({
    primary: [schedule.name],
    secondary: [
      schedule.description,
      t(`state.${schedule.state}`),
      projectOptions.find((project) => project.id === schedule.projectId)?.name,
      assigneeDisplayOptions.find(
        (person) => person.id === taskScheduleAssigneeId(schedule),
      )?.name,
    ],
  }));

  const shownValue = shownState ?? ALL_STATES;
  // The first-use text stays for a workspace with no schedules at all.
  const otherStates = otherStateCounts.filter(({ count }) => count > 0);
  const isFilteredEmpty =
    loaded.length === 0 && selectedState !== null && otherStates.length > 0;

  useLoadWhenVisible(boundaryRef, {
    armed:
      !searching &&
      Boolean(additionalNextCursor) &&
      !isLoadingMore &&
      !isRefreshing &&
      !hasFailed,
    // A new last row means a moved boundary, which asks for the next page.
    boundaryKey: loaded.at(-1)?.id ?? "",
    onVisible: handleLoadMore,
  });

  return (
    <Tabs
      className="flex flex-col gap-4"
      onValueChange={handleStateChange}
      value={shownValue}
    >
      <h1 className="sr-only">{t("Page.title")}</h1>
      <div className="@container/page-toolbar flex flex-wrap items-center justify-between gap-3">
        <TabsList
          aria-label={t("stateFilter")}
          className={cn(
            SEGMENTED_TABS_LIST_CLASS_NAME,
            "h-auto max-w-full w-fit flex-wrap",
          )}
        >
          <TabsTrigger
            className={SEGMENTED_TAB_TRIGGER_CLASS_NAME}
            ref={allTabRef}
            value={ALL_STATES}
          >
            {t("filterAll")}
          </TabsTrigger>
          {Object.values(TaskScheduleState).map((value) => (
            <TabsTrigger
              className={SEGMENTED_TAB_TRIGGER_CLASS_NAME}
              key={value}
              value={value}
            >
              {t(`state.${value}`)}
            </TabsTrigger>
          ))}
        </TabsList>
        <PageSearchActions>
          <PageSearchField
            inHeader
            placeholder={tSearch("schedules")}
            value={query}
            loading={isSearchLoading}
            onValueChange={setQuery}
          />

          {/* Phone: search takes its row; view switch and create share the next. */}
          <div className="flex w-full items-center justify-between gap-2 sm:w-auto">
            <ListGridViewSwitch
              value={viewMode}
              data-testid="schedules-view-mode-switch"
              onChange={(next) => {
                setViewMode(next);
                document.cookie = serializeSchedulesViewModeCookie(next);
              }}
              labels={{ list: t("viewList"), grid: t("viewGrid") }}
            />
            {canCreate ? (
              <Button
                // 40px like the search field and view switch while the toolbar is stacked.
                className="h-10 @2xl/page-toolbar:h-8"
                onClick={() => setIsCreateOpen(true)}
                size="sm"
              >
                <Plus className="size-4" aria-hidden />
                {t("newSchedule")}
              </Button>
            ) : null}
          </div>
        </PageSearchActions>
      </div>

      {/* One panel, always the shown state's, so the list is its tab's panel. */}
      {/* The rows stay the old state's until the navigation lands, so dim them. */}
      <TabsContent
        className={cn(
          HOLDER_CLASS,
          "flex flex-col gap-4 motion-safe:transition-opacity",
          isFiltering && "opacity-50",
        )}
        value={shownValue}
        aria-busy={isFiltering || undefined}
      >
        {searching && rows.length === 0 ? (
          <p
            className="text-muted-foreground p-4 text-center text-sm"
            role="status"
          >
            {additionalNextCursor
              ? hasFailed
                ? null
                : tSearch("searching")
              : tSearch("noMatches")}
          </p>
        ) : isFilteredEmpty ? (
          <div className="motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-1 flex flex-col items-center gap-2 px-4 py-16 text-center duration-200 ease-out">
            <CalendarSync
              className="text-muted-foreground size-6"
              aria-hidden
            />
            <p className="text-sm font-medium">
              {t(`emptyFiltered.${selectedState}`)}
            </p>
            <p className="text-muted-foreground max-w-sm text-sm text-pretty">
              {t("emptyFilteredOthers", {
                states: formatter.list(
                  otherStates.map(({ state, count }) =>
                    t(`stateCount.${state}`, { count }),
                  ),
                  { type: "conjunction" },
                ),
              })}
            </p>
            <Button
              className="mt-2"
              onClick={handleShowAll}
              size="sm"
              variant="outline"
            >
              {t("showAll")}
            </Button>
          </div>
        ) : rows.length === 0 ? (
          <div className="motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-1 flex flex-col items-center gap-2 px-4 py-16 text-center duration-200 ease-out">
            <CalendarSync
              className="text-muted-foreground size-6"
              aria-hidden
            />
            <p className="text-muted-foreground max-w-sm text-sm text-pretty">
              {t("empty")}
            </p>
          </div>
        ) : (
          <ul
            data-view={viewMode}
            className={
              viewMode === "grid"
                ? "grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3"
                : "flex flex-col gap-2"
            }
          >
            {rows.map((schedule) => (
              <TaskScheduleRow
                assigneeDisplayOptions={assigneeDisplayOptions}
                canCreatePrivate={canCreatePrivate}
                canDeleteUnowned={canDeleteUnowned}
                coworkerOptions={coworkerOptions}
                onChanged={handleScheduleChanged}
                key={schedule.id}
                projectOptions={projectOptions}
                schedule={schedule}
                viewMode={viewMode}
              />
            ))}
          </ul>
        )}

        {additionalNextCursor ? (
          // Loads on its own as it scrolls into view, and stays a button so a
          // click works where no observer runs.
          <div
            className="flex flex-col items-center gap-2"
            data-testid="schedules-load-more"
            ref={boundaryRef}
          >
            {hasFailed ? (
              <p className="text-destructive text-xs" role="alert">
                {t("loadMoreError")}
              </p>
            ) : null}
            <Button
              disabled={isRefreshing}
              loading={isLoadingMore}
              onClick={handleLoadMore}
              size="sm"
              variant="outline"
            >
              {t("loadMore")}
            </Button>
          </div>
        ) : null}
      </TabsContent>

      {isCreateOpen ? (
        <TaskScheduleDialog
          initialBlueprint={{ projectId: selectedProjectId }}
          coworkerOptions={coworkerOptions}
          projectOptions={projectOptions}
          canCreatePrivate={canCreatePrivate}
          onClose={() => setIsCreateOpen(false)}
          onSaved={(scheduleId) => router.push(taskSchedulePath(scheduleId))}
        />
      ) : null}
    </Tabs>
  );
}
