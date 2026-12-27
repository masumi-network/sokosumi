import type { TaskSchedule } from "@sokosumi/core-client";
import { CalendarSync } from "lucide-react";
import { TaskScheduleStateBadge } from "@/app/tasks/components/task-schedule-state-badge";
import {
  taskScheduleAssigneeLabel,
  taskSchedulePath,
} from "@/app/tasks/utils/task-schedule-view";
import { type ListColumn, ListRow, ListTable } from "@/components/list-table";
import type { CoworkerOption } from "@/lib/types/coworker";

import { ProjectOverviewSection } from "./project-overview-section";

/** This Project's Task Schedules, as the Schedules list draws them. */
export function ProjectSchedules({
  projectId,
  schedules,
  hasMore,
  assigneeOptions,
  formatRule,
  formatNextRun,
  labels,
}: {
  projectId: string;
  schedules: TaskSchedule[];
  hasMore: boolean;
  /** Names of stored assignees. Null when they did not load. */
  assigneeOptions: CoworkerOption[] | null;
  formatRule: (rule: TaskSchedule["rule"]) => string;
  /** On the schedule's own clock, as its rule reads. */
  formatNextRun: (date: Date, timeZone: string) => string;
  labels: {
    title: string;
    empty: string;
    viewAll: string;
    name: string;
    status: string;
    assignee: string;
    nextRun: string;
    noNextRun: string;
    unassigned: string;
    unavailable: string;
    state: Record<TaskSchedule["state"], string>;
  };
}) {
  const columns: ListColumn<"state" | "assignee" | "nextRun">[] = [
    { id: "state", label: labels.status, className: "w-36" },
    {
      id: "assignee",
      label: labels.assignee,
      className: "hidden w-36 @3xl/list:table-cell",
    },
    {
      id: "nextRun",
      label: labels.nextRun,
      className: "hidden w-48 @xl/list:table-cell",
    },
  ];

  return (
    <ProjectOverviewSection
      testId="project-schedules"
      title={labels.title}
      count={hasMore ? undefined : schedules.length}
      link={
        schedules.length
          ? {
              href: `/schedules?projectId=${encodeURIComponent(projectId)}`,
              label: labels.viewAll,
            }
          : undefined
      }
      empty={schedules.length ? null : labels.empty}
    >
      <ListTable label={labels.title} title={labels.name} columns={columns}>
        {schedules.map((schedule) => (
          <ListRow
            key={schedule.id}
            columns={columns}
            href={taskSchedulePath(schedule.id)}
            lead={
              <CalendarSync
                aria-hidden
                className="text-muted-foreground size-4"
              />
            }
            title={schedule.name}
            sub={formatRule(schedule.rule)}
            cells={{
              state: (
                <TaskScheduleStateBadge
                  schedule={schedule}
                  label={labels.state[schedule.state]}
                />
              ),
              assignee: assigneeOptions ? (
                <span className="truncate">
                  {taskScheduleAssigneeLabel(schedule, assigneeOptions, {
                    unassigned: labels.unassigned,
                    unavailable: labels.unavailable,
                  })}
                </span>
              ) : null,
              nextRun: (
                <span className="truncate">
                  {schedule.nextRunAt
                    ? formatNextRun(schedule.nextRunAt, schedule.rule.timezone)
                    : labels.noNextRun}
                </span>
              ),
            }}
          />
        ))}
      </ListTable>
    </ProjectOverviewSection>
  );
}
