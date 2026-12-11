import {
  type TaskSchedule,
  TaskScheduleEndsMode,
  type TaskScheduleRun,
  TaskScheduleState,
  TaskVisibility,
} from "@sokosumi/core-client";
import { ArrowLeft } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { getFormatter, getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ProjectScopeMarker } from "@/app/components/project-scope/project-scope-marker";
import { ScheduleResultsDocumentButton } from "@/app/schedules/components/schedule-results-document-button";
import { seoMonitorPlanText } from "@/app/seo/components/seo-monitor-text";
import TaskDetailLoading from "@/app/tasks/[taskId]/loading";
import { TaskDescription } from "@/app/tasks/components/task-description";
import { TaskScheduleActions } from "@/app/tasks/components/task-schedule-actions";
import { TaskScheduleStateBadge } from "@/app/tasks/components/task-schedule-state-badge";
import { TaskStatusBadge } from "@/app/tasks/components/task-status-badge";
import {
  TASK_DETAIL_GRID_CLASS,
  TASK_DETAIL_MAIN_CLASS,
  TASK_DETAIL_SHELL_CLASS,
  TASK_DETAIL_SIDEBAR_CLASS,
} from "@/app/tasks/constants";
import { taskHref } from "@/app/tasks/utils/task-href";
import { loadTaskScheduleAssigneeOptions } from "@/app/tasks/utils/task-schedule-assignee-options";
import {
  formatTaskScheduleRule,
  formatTaskScheduleTime,
  TASK_SCHEDULES_PATH,
  taskScheduleAssigneeLabel,
  taskScheduleZoneName,
} from "@/app/tasks/utils/task-schedule-view";
import { buildTaskStatusLabels } from "@/app/tasks/utils/task-status-labels";
import { BackLink } from "@/components/back-link";
import { Badge } from "@/components/ui/badge";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
  HOLDER_ITEM_HOVER_CLASS,
} from "@/components/ui/holder-surface";
import { getSession } from "@/lib/auth/auth.server";
import { viewerIsOrganizationOwnerOrAdmin } from "@/lib/helpers/organization-member";
import { getProjectFilterOptions } from "@/lib/helpers/project-filter-options";
import { taskService } from "@/lib/services/task.service";
import { taskScheduleService } from "@/lib/services/task-schedule.service";
import { userService } from "@/lib/services/user.service";
import { cn } from "@/lib/utils";

const UPCOMING_RUNS_LIMIT = 10;
// ponytail: one max page, then drop CANCELED. Page further if a schedule can cancel more than 100 future runs.
const UPCOMING_RUNS_FETCH_LIMIT = 100;
const CREATED_TASKS_LIMIT = 20;
/**
 * A Run now Run takes its time just before its Task is stored, so the label
 * lookup starts a little before the oldest listed Task. Archived Tasks keep
 * their Run rows, so the service reads every page in that window.
 */
const MANUAL_RUN_LOOKBACK_MS = 60_000;
const MANUAL_RUNS_FETCH_LIMIT = 100;

interface TaskScheduleDetailPageProps {
  params: Promise<{ scheduleId: string }>;
}

export async function generateMetadata({
  params,
}: TaskScheduleDetailPageProps): Promise<Metadata> {
  const { scheduleId } = await params;
  const [schedule, t] = await Promise.all([
    taskScheduleService.getSchedule(scheduleId),
    getTranslations("App.Tasks.Schedules.Page"),
  ]);

  return { title: schedule?.name ?? t("title") };
}

export default function TaskScheduleDetailPage({
  params,
}: TaskScheduleDetailPageProps) {
  return (
    <Suspense fallback={<TaskDetailLoading />}>
      <TaskScheduleDetailContent params={params} />
    </Suspense>
  );
}

async function TaskScheduleDetailContent({
  params,
}: TaskScheduleDetailPageProps) {
  const { scheduleId } = await params;
  await connection();
  const [schedule, session] = await Promise.all([
    taskScheduleService.getSchedule(scheduleId),
    getSession(),
  ]);
  if (!schedule || !session) {
    notFound();
  }

  const activeOrganizationId = session.session.activeOrganizationId ?? null;
  const now = new Date();
  // Releases run on a timer, so a run can be due a while before its Task exists.
  const dueAt =
    schedule.state === TaskScheduleState.ACTIVE &&
    schedule.nextRunAt !== null &&
    schedule.nextRunAt <= now
      ? schedule.nextRunAt
      : null;
  const [
    assigneeOptions,
    projectOptions,
    runs,
    createdTasks,
    members,
    t,
    tSchedule,
    tStatus,
    tTaskDetail,
    formatter,
    tSeo,
  ] = await Promise.all([
    loadTaskScheduleAssigneeOptions(activeOrganizationId),
    getProjectFilterOptions(schedule.projectId),
    taskScheduleService.listUpcomingRuns(schedule.id, {
      from: dueAt ?? now,
      limit: UPCOMING_RUNS_FETCH_LIMIT,
    }),
    taskService.listTasks({
      scheduleId: schedule.id,
      scope: "workspace",
      sort: "createdAt",
      limit: CREATED_TASKS_LIMIT,
    }),
    userService.getMyMembersWithOrganizations(),
    getTranslations("App.Tasks.Schedules"),
    getTranslations("App.Tasks.Schedule"),
    getTranslations("App.Tasks.Filters.statusOptions"),
    getTranslations("App.Tasks.Detail"),
    getFormatter(),
    getTranslations("App.Seo"),
  ]);
  // An SEO monitor's plan sentence in the reader's language; Core's description is English.
  const description = schedule.seoMonitor
    ? seoMonitorPlanText(tSeo, formatter, {
        ...schedule.seoMonitor,
        rule: schedule.rule,
      })
    : schedule.description;
  const statusLabels = buildTaskStatusLabels((key) => tStatus(key));
  const project = projectOptions.find(
    (option) => option.id === schedule.projectId,
  );
  const oldestCreatedAt = Math.min(
    ...createdTasks.tasks.map((task) => task.createdAt.getTime()),
  );
  const manualRuns =
    createdTasks.tasks.length === 0
      ? []
      : await taskScheduleService.listManualRuns(schedule.id, {
          from: new Date(oldestCreatedAt - MANUAL_RUN_LOOKBACK_MS),
          limit: MANUAL_RUNS_FETCH_LIMIT,
        });
  const manualTaskIds = new Set(manualRuns.map((run) => run.releasedTaskId));
  const upcomingRuns = runs
    // A RELEASED row can only show here when its release lands mid-render.
    .filter((run) => run.state !== "CANCELED" && run.state !== "RELEASED")
    .slice(0, UPCOMING_RUNS_LIMIT);
  // Run times read on the schedule's own clock, as its rule does.
  const timeZone = schedule.rule.timezone;
  const nextRun = schedule.nextRunAt
    ? formatTaskScheduleTime(schedule.nextRunAt, timeZone, formatter)
    : null;
  const isDue = (run: TaskScheduleRun) =>
    dueAt !== null &&
    run.state === "PLANNED" &&
    run.effectiveScheduledAt <= now;
  const followingRunAt = dueAt
    ? upcomingRuns.find((run) => !isDue(run) && run.state !== "SKIPPED")
        ?.effectiveScheduledAt
    : undefined;
  const followingRun = followingRunAt
    ? formatTaskScheduleTime(followingRunAt, timeZone, formatter)
    : null;

  return (
    <div className="min-h-full w-full">
      <ProjectScopeMarker projectId={schedule.projectId ?? null} />
      <div className={TASK_DETAIL_SHELL_CLASS}>
        <div className={TASK_DETAIL_GRID_CLASS}>
          <div className={TASK_DETAIL_MAIN_CLASS}>
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <BackLink
                  href={TASK_SCHEDULES_PATH}
                  className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1.5 text-sm transition-colors"
                >
                  <ArrowLeft className="size-4" aria-hidden />
                  {t("Detail.back")}
                </BackLink>
                {schedule.canWrite ? (
                  <TaskScheduleActions
                    schedule={schedule}
                    coworkerOptions={assigneeOptions.selectableOptions}
                    projectOptions={projectOptions}
                    canCreatePrivate={activeOrganizationId !== null}
                    canDeleteUnowned={viewerIsOrganizationOwnerOrAdmin(
                      activeOrganizationId,
                      members,
                    )}
                  />
                ) : null}
              </div>
              <h1 className="text-xl leading-tight font-semibold tracking-tight">
                {schedule.name}
              </h1>
            </div>

            {description ? (
              <TaskDescription
                title={tTaskDetail("description")}
                description={description}
                expandLabel={tTaskDetail("expand")}
                collapseLabel={tTaskDetail("collapse")}
              />
            ) : null}

            <UpcomingRuns
              runs={upcomingRuns}
              isActive={schedule.state === TaskScheduleState.ACTIVE}
              isDue={isDue}
              timeZone={timeZone}
              formatter={formatter}
              t={t}
            />

            <section className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-muted-foreground text-xs font-medium">
                  {t("Detail.createdTasks")}
                </h2>
                {/* The action reads every done run and says when none has a
                    result. A private Schedule's results stay out of an
                    organization's shared Files. */}
                {createdTasks.tasks.length > 0 &&
                !(
                  activeOrganizationId &&
                  schedule.visibility === TaskVisibility.PRIVATE
                ) ? (
                  <ScheduleResultsDocumentButton
                    scheduleId={schedule.id}
                    scheduleName={schedule.name}
                    activeOrganizationId={activeOrganizationId}
                  />
                ) : null}
              </div>
              {createdTasks.tasks.length === 0 ? (
                <p className="text-muted-foreground text-sm">
                  {t("Detail.noCreatedTasks")}
                </p>
              ) : (
                <ul className={cn(HOLDER_CLASS, "flex flex-col gap-1")}>
                  {createdTasks.tasks.map((task) => (
                    <li key={task.id}>
                      <Link
                        href={taskHref(task)}
                        className={cn(
                          HOLDER_ITEM_CLASS,
                          HOLDER_ITEM_HOVER_CLASS,
                          "flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 transition-colors",
                        )}
                      >
                        {/* Own line on a phone: the date and badges would squeeze the name to nothing. */}
                        <span className="min-w-0 basis-full truncate text-sm font-medium sm:basis-0 sm:flex-1">
                          {task.name}
                        </span>
                        {manualTaskIds.has(task.id) ? (
                          <Badge variant="outline" className="rounded-sm">
                            {t("Detail.taskRunNow")}
                          </Badge>
                        ) : null}
                        <span className="text-muted-foreground shrink-0 text-xs tabular-nums">
                          {formatter.dateTime(task.createdAt, "dateTime")}
                        </span>
                        <TaskStatusBadge
                          status={task.status}
                          label={statusLabels[task.status]}
                          className="rounded-sm"
                        />
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>

          <aside className={TASK_DETAIL_SIDEBAR_CLASS}>
            <section className="space-y-4">
              <h2 className="text-muted-foreground text-xs font-medium">
                {t("Detail.properties")}
              </h2>
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-3 text-sm">
                <Property label={t("Detail.state")}>
                  <TaskScheduleStateBadge
                    schedule={schedule}
                    label={t(`state.${schedule.state}`)}
                  />
                </Property>
                <Property label={t("Detail.rule")}>
                  {formatTaskScheduleRule(schedule.rule, formatter, tSchedule)}
                  <span className="text-muted-foreground block text-xs">
                    {t("zoneTime", { zone: taskScheduleZoneName(timeZone) })}
                  </span>
                </Property>
                <Property label={t("Detail.nextRun")}>
                  {dueAt ? (
                    <>
                      {t("Detail.dueNow")}
                      <span className="text-muted-foreground block text-xs">
                        {t("Detail.dueNowHint")}
                      </span>
                    </>
                  ) : nextRun ? (
                    <span className="tabular-nums">
                      {nextRun.schedule}
                      {nextRun.local ? (
                        <span className="text-muted-foreground block text-xs">
                          {t("localTime", { datetime: nextRun.local })}
                        </span>
                      ) : null}
                    </span>
                  ) : (
                    t("noNextRun")
                  )}
                </Property>
                {followingRun ? (
                  <Property label={t("Detail.thenRun")}>
                    <span className="tabular-nums">
                      {followingRun.schedule}
                      {followingRun.local ? (
                        <span className="text-muted-foreground block text-xs">
                          {t("localTime", { datetime: followingRun.local })}
                        </span>
                      ) : null}
                    </span>
                  </Property>
                ) : null}
                <Property label={t("Detail.ends")}>
                  {formatEnds(schedule, t, (date) =>
                    formatter.dateTime(date, { dateStyle: "medium", timeZone }),
                  )}
                </Property>
                <Property label={t("Detail.assignee")}>
                  {taskScheduleAssigneeLabel(
                    schedule,
                    assigneeOptions.displayOptions,
                    {
                      unassigned: t("unassigned"),
                      unavailable: t("unavailableAssignee"),
                    },
                  )}
                </Property>
                <Property label={t("Detail.project")}>
                  {project ? (
                    <Link
                      href={`/projects/${project.id}`}
                      className="hover:underline"
                    >
                      {project.name}
                    </Link>
                  ) : (
                    t("Detail.noProject")
                  )}
                </Property>
                <Property label={t("Detail.released")}>
                  <span className="tabular-nums">
                    {formatter.number(schedule.releasedCount)}
                  </span>
                </Property>
              </dl>
            </section>
          </aside>
        </div>
      </div>
    </div>
  );
}

function UpcomingRuns({
  runs,
  isActive,
  isDue,
  timeZone,
  formatter,
  t,
}: {
  runs: TaskScheduleRun[];
  isActive: boolean;
  isDue: (run: TaskScheduleRun) => boolean;
  timeZone: string;
  formatter: Awaited<ReturnType<typeof getFormatter>>;
  t: Awaited<ReturnType<typeof getTranslations<"App.Tasks.Schedules">>>;
}) {
  return (
    <section className="space-y-3">
      <h2 className="text-muted-foreground text-xs font-medium">
        {t("Detail.upcomingRuns")}
      </h2>
      {runs.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          {isActive
            ? t("Detail.noUpcomingRuns")
            : t("Detail.noUpcomingRunsInactive")}
        </p>
      ) : (
        <ul className={cn(HOLDER_CLASS, "flex flex-col gap-1")}>
          {runs.map((run) => {
            const isMoved =
              run.originalScheduledAt !== null &&
              run.originalScheduledAt.getTime() !==
                run.effectiveScheduledAt.getTime();
            const runTime = formatTaskScheduleTime(
              run.effectiveScheduledAt,
              timeZone,
              formatter,
            );
            return (
              <li
                key={run.id}
                className={cn(
                  HOLDER_ITEM_CLASS,
                  "flex items-center justify-between gap-3 px-4 py-2.5 text-sm",
                )}
              >
                <span className="flex min-w-0 flex-col tabular-nums">
                  <span
                    className={
                      run.state === "SKIPPED"
                        ? "text-muted-foreground line-through"
                        : undefined
                    }
                  >
                    {runTime.schedule}
                  </span>
                  {runTime.local ? (
                    <span className="text-muted-foreground text-xs">
                      {t("localTime", { datetime: runTime.local })}
                    </span>
                  ) : null}
                </span>
                {isDue(run) ? (
                  <Badge variant="outline" className="rounded-sm">
                    {t("Detail.dueNow")}
                  </Badge>
                ) : run.state === "SKIPPED" ? (
                  <Badge variant="outline" className="rounded-sm">
                    {t("Detail.runSkipped")}
                  </Badge>
                ) : isMoved ? (
                  <Badge variant="outline" className="rounded-sm">
                    {t("Detail.runMoved")}
                  </Badge>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function Property({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </>
  );
}

function formatEnds(
  schedule: TaskSchedule,
  t: Awaited<ReturnType<typeof getTranslations<"App.Tasks.Schedules">>>,
  formatDate: (date: Date) => string,
): string {
  // An ended schedule keeps its planned end in the rule; once ended, it no longer applies.
  if (schedule.state === TaskScheduleState.ENDED) {
    return t(`state.${TaskScheduleState.ENDED}`);
  }
  const { endsMode, endsOn, targetRunCount } = schedule.rule;
  if (endsMode === TaskScheduleEndsMode.ON && endsOn) {
    return t("Detail.endsOn", { date: formatDate(endsOn) });
  }
  if (endsMode === TaskScheduleEndsMode.AFTER && targetRunCount != null) {
    return t("Detail.endsAfter", { count: targetRunCount });
  }
  return t("Detail.endsNever");
}
