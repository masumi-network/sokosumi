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
import { PageEmpty } from "@/components/common/page-empty";
import { ListTable } from "@/components/list-table";
import { PageHeader } from "@/components/page-header";
import { PageSearchField } from "@/components/page-search-field";
import { Button } from "@/components/ui/button";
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
import { type TaskScheduleColumn, TaskScheduleRow } from "./task-schedule-row";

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

  const isFirstUse = loaded.length === 0 && !searching && !isFilteredEmpty;

  const newScheduleButton = (
    <Button onClick={() => setIsCreateOpen(true)}>
      <Plus aria-hidden />
      {t("newSchedule")}
    </Button>
  );
  const columns: TaskScheduleColumn[] = [
    { id: "state", label: t("columns.state"), className: "w-28" },
    {
      id: "project",
      label: t("columns.project"),
      className: "hidden w-44 @4xl/list:table-cell",
    },
    {
      id: "assignee",
      label: t("columns.assignee"),
      className: "hidden w-36 @3xl/list:table-cell",
    },
    {
      id: "nextRun",
      label: t("columns.nextRun"),
      className: "hidden w-48 @xl/list:table-cell",
    },
  ];
  const rowProps = {
    assigneeDisplayOptions,
    canCreatePrivate,
    canDeleteUnowned,
    coworkerOptions,
    onChanged: handleScheduleChanged,
    projectOptions,
  };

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
      className="gap-0"
      onValueChange={handleStateChange}
      value={shownValue}
    >
      <PageHeader
        title={t("Page.title")}
        // The first empty page holds the button itself.
        actions={canCreate && !isFirstUse ? newScheduleButton : null}
        search={
          loaded.length > 0 || searching ? (
            <PageSearchField
              inHeader
              placeholder={tSearch("schedules")}
              value={query}
              loading={isSearchLoading}
              onValueChange={setQuery}
            />
          ) : null
        }
        tabs={
          isFirstUse ? null : (
            <TabsList
              aria-label={t("stateFilter")}
              className={SEGMENTED_TABS_LIST_CLASS_NAME}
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
          )
        }
        views={
          loaded.length > 0 ? (
            <ListGridViewSwitch
              value={viewMode}
              data-testid="schedules-view-mode-switch"
              onChange={(next) => {
                setViewMode(next);
                document.cookie = serializeSchedulesViewModeCookie(next);
              }}
              labels={{ list: t("viewList"), grid: t("viewGrid") }}
            />
          ) : null
        }
      />

      {/* One panel, always the shown state's, so the list is its tab's panel. */}
      {/* The rows stay the old state's until the navigation lands, so dim them. */}
      <TabsContent
        className={cn(
          "flex flex-col gap-4 motion-safe:transition-opacity",
          isFiltering && "opacity-50",
        )}
        value={shownValue}
        aria-busy={isFiltering || undefined}
      >
        {searching && rows.length === 0 ? (
          additionalNextCursor ? (
            <p
              className="text-muted-foreground p-4 text-center text-sm"
              role="status"
            >
              {hasFailed ? null : tSearch("searching")}
            </p>
          ) : (
            <PageEmpty
              kind="none"
              title={tSearch("noMatches")}
              description={tSearch("noMatchesDescription", {
                query: query.trim(),
              })}
              action={
                <Button onClick={() => setQuery("")} variant="outline">
                  {tSearch("clear")}
                </Button>
              }
            />
          )
        ) : isFilteredEmpty ? (
          <PageEmpty
            kind="first"
            icon={CalendarSync}
            title={t(`emptyFiltered.${selectedState}`)}
            description={t("emptyFilteredOthers", {
              states: formatter.list(
                otherStates.map(({ state, count }) =>
                  t(`stateCount.${state}`, { count }),
                ),
                { type: "conjunction" },
              ),
            })}
            action={
              <Button onClick={handleShowAll} variant="outline">
                {t("showAll")}
              </Button>
            }
          />
        ) : rows.length === 0 ? (
          <PageEmpty
            kind="first"
            icon={CalendarSync}
            title={t("empty.title")}
            description={t("empty.description")}
            action={canCreate ? newScheduleButton : null}
          />
        ) : viewMode === "list" ? (
          <ListTable
            label={t("Page.title")}
            title={t("columns.name")}
            columns={columns}
            actionsLabel={t("Actions.more")}
            actionsClassName="w-14 @4xl/list:w-32"
          >
            {rows.map((schedule) => (
              <TaskScheduleRow
                {...rowProps}
                columns={columns}
                key={schedule.id}
                schedule={schedule}
              />
            ))}
          </ListTable>
        ) : (
          <ul className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3">
            {rows.map((schedule) => (
              <TaskScheduleRow
                {...rowProps}
                key={schedule.id}
                schedule={schedule}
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
