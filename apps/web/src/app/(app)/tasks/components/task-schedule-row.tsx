"use client";

import { type TaskSchedule, TaskScheduleState } from "@sokosumi/core-client";
import { CalendarSync } from "lucide-react";
import Link from "next/link";
import { useFormatter, useTranslations } from "next-intl";
import { useOptimistic } from "react";
import { ProjectAvatar } from "@/app/projects/components/project-avatar";
import { ProjectName } from "@/app/projects/components/project-name";
import { AssigneeAvatar } from "@/app/tasks/components/assignee-avatar";
import type { TaskAssigneeView } from "@/app/tasks/types/task-board";
import {
  formatTaskScheduleRule,
  formatTaskScheduleTime,
  taskScheduleAssigneeId,
  taskScheduleAssigneeLabel,
  taskSchedulePath,
  taskScheduleZoneName,
} from "@/app/tasks/utils/task-schedule-view";
import type { ProjectFilterOption } from "@/app/tasks/utils/tasks-filters";
import { type ListColumn, ListRow } from "@/components/list-table";
import {
  HOLDER_ITEM_CLASS,
  HOLDER_ITEM_HOVER_CLASS,
} from "@/components/ui/holder-surface";
import type { CoworkerOption } from "@/lib/types/coworker";
import { cn } from "@/lib/utils";

import {
  type ScheduleToggleAction,
  TaskScheduleActions,
} from "./task-schedule-actions";
import { TaskScheduleStateBadge } from "./task-schedule-state-badge";

export type TaskScheduleColumn = ListColumn<
  "state" | "project" | "assignee" | "nextRun"
>;

interface TaskScheduleRowProps {
  schedule: TaskSchedule;
  /** Set in the list view: the row is a table row. Without it, a card. */
  columns?: readonly TaskScheduleColumn[];
  /** Names and avatars of stored assignees, wider than the create picker. */
  assigneeDisplayOptions: CoworkerOption[];
  /** The create picker's choices, for the edit dialog. */
  coworkerOptions: CoworkerOption[];
  projectOptions: ProjectFilterOption[];
  canCreatePrivate: boolean;
  /** Delete of a schedule with no Owner. Defaults closed. */
  canDeleteUnowned?: boolean;
  onChanged: () => void;
}

function toAssigneeView(option: CoworkerOption): TaskAssigneeView {
  return {
    id: option.id,
    name: option.name,
    image: option.image,
    slug: option.slug,
    kind: option.kind ?? "coworker",
    avatarSeed: option.avatarSeed,
  };
}

/**
 * One Task Schedule: who runs it and where it lives, its rule, its state, and
 * its next run. Members who may change it do so in place; everyone opens its
 * detail page.
 */
export function TaskScheduleRow({
  schedule: savedSchedule,
  columns,
  assigneeDisplayOptions,
  coworkerOptions,
  projectOptions,
  canCreatePrivate,
  canDeleteUnowned = false,
  onChanged,
}: TaskScheduleRowProps) {
  const t = useTranslations("App.Tasks.Schedules");
  const tSchedule = useTranslations("App.Tasks.Schedule");
  const formatter = useFormatter();
  // A pause or resume shows at once. React drops this value when the action
  // ends: with the revalidated schedule, or alone when the change failed.
  const [schedule, showStateChange] = useOptimistic(
    savedSchedule,
    (current, action: ScheduleToggleAction): TaskSchedule =>
      action === "pause"
        ? { ...current, state: TaskScheduleState.PAUSED, nextRunAt: null }
        : { ...current, state: TaskScheduleState.ACTIVE },
  );

  const assigneeId = taskScheduleAssigneeId(schedule);
  const assignee = assigneeId
    ? (assigneeDisplayOptions.find((option) => option.id === assigneeId) ??
      null)
    : null;
  const project = schedule.projectId
    ? (projectOptions.find((option) => option.id === schedule.projectId) ??
      null)
    : null;
  const sourceName = project?.name ?? t("workspace");
  const assigneeLabel = taskScheduleAssigneeLabel(
    schedule,
    assigneeDisplayOptions,
    { unassigned: t("unassigned"), unavailable: t("unavailableAssignee") },
  );
  // Core works out the next run of a resumed schedule, and may end it. Say
  // nothing about the next run until that answer is here, but keep its line
  // so the row does not change height.
  const isResuming =
    schedule !== savedSchedule && schedule.state === TaskScheduleState.ACTIVE;
  // Every time reads on the schedule's own clock, as its rule does.
  const nextRun = schedule.nextRunAt
    ? formatTaskScheduleTime(
        schedule.nextRunAt,
        schedule.rule.timezone,
        formatter,
      )
    : null;
  const nextRunLabel = isResuming
    ? "\u00a0"
    : !nextRun
      ? t("noNextRun")
      : nextRun.local
        ? t("nextRunWithLocal", {
            datetime: nextRun.schedule,
            local: nextRun.local,
          })
        : t("nextRun", { datetime: nextRun.schedule });

  const rule = (
    <>
      {formatTaskScheduleRule(schedule.rule, formatter, tSchedule)}
      {" · "}
      {t("zoneTime", { zone: taskScheduleZoneName(schedule.rule.timezone) })}
    </>
  );
  const stateBadge = (
    <TaskScheduleStateBadge
      label={t(`state.${schedule.state}`)}
      schedule={schedule}
    />
  );
  const actions = schedule.canWrite ? (
    <TaskScheduleActions
      inRow={columns !== undefined}
      onChanged={onChanged}
      onStateChanging={showStateChange}
      schedule={schedule}
      coworkerOptions={coworkerOptions}
      projectOptions={projectOptions}
      canCreatePrivate={canCreatePrivate}
      canDeleteUnowned={canDeleteUnowned}
    />
  ) : null;

  if (columns) {
    return (
      <ListRow
        columns={columns}
        href={taskSchedulePath(schedule.id)}
        lead={
          <CalendarSync aria-hidden className="text-muted-foreground size-4" />
        }
        title={schedule.name}
        sub={rule}
        cells={{
          state: stateBadge,
          project: project ? (
            <ProjectName project={project} />
          ) : (
            <span className="truncate">{sourceName}</span>
          ),
          assignee: <span className="truncate">{assigneeLabel}</span>,
          nextRun: isResuming ? null : nextRun ? (
            <span className="flex min-w-0 flex-col">
              <span className="truncate">{nextRun.schedule}</span>
              {nextRun.local ? (
                <span className="truncate">
                  {t("localTime", { datetime: nextRun.local })}
                </span>
              ) : null}
            </span>
          ) : (
            <span className="truncate">{t("noNextRun")}</span>
          ),
        }}
        actions={actions}
      />
    );
  }

  return (
    <li
      className={cn(
        HOLDER_ITEM_CLASS,
        HOLDER_ITEM_HOVER_CLASS,
        "press relative flex min-w-0 flex-col gap-3 p-3 transition-colors",
      )}
      data-testid="schedule-row"
    >
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <span
          aria-hidden
          className="shrink-0"
          data-testid="schedule-row-assignee"
          title={assigneeLabel}
        >
          <AssigneeAvatar
            assignee={assignee ? toAssigneeView(assignee) : null}
            size="sm"
          />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Link
              className="text-foreground text-sm font-medium break-words after:absolute after:inset-0 after:rounded-lg focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring"
              href={taskSchedulePath(schedule.id)}
            >
              {schedule.name}
            </Link>
            {stateBadge}
          </div>
          <div className="text-muted-foreground flex flex-col items-start gap-x-3 gap-y-1 text-xs">
            <span>{assigneeLabel}</span>
            <span className="flex min-w-0 items-center gap-1.5">
              {project ? (
                <ProjectAvatar
                  className="size-4 rounded-sm"
                  logo={project.logo}
                  name={project.name}
                />
              ) : null}
              <span className="break-words">{sourceName}</span>
            </span>
            <span>{rule}</span>
            <span className="tabular-nums">{nextRunLabel}</span>
          </div>
        </div>
      </div>
      {actions ? <div className="relative z-10 shrink-0">{actions}</div> : null}
    </li>
  );
}
