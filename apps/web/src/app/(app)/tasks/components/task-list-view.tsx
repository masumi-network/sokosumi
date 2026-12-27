"use client";

import { ListTodo, MessageSquare } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { ProjectName } from "@/app/projects/components/project-name";
import type { TaskWithCoworker } from "@/app/tasks/types/task-board";
import { taskHref } from "@/app/tasks/utils/task-href";
import { type ListColumn, ListRow, ListTable } from "@/components/list-table";
import type { TaskStatus } from "@/lib/types/core-dto";
import { TaskDetailLink } from "./task-detail-link";
import { TaskDueBadge } from "./task-due-badge";
import { TaskMentionMark } from "./task-mention-mark";
import { TaskActorCluster } from "./task-meta";
import { TaskOpenSubtasks } from "./task-open-subtasks";
import { TaskPriorityMark } from "./task-priority-mark";
import { TaskPrivateIndicator } from "./task-private-indicator";
import { TaskResultMatch } from "./task-result-match";
import { TaskRunAtBadge } from "./task-run-at-badge";
import { TaskStatusAge } from "./task-status-age";
import { TaskStatusBadge } from "./task-status-badge";
import { TaskSubtaskProgress } from "./task-subtask-progress";
import { TaskTags } from "./task-tags";

interface TaskListViewProps {
  tasks: TaskWithCoworker[];
  footer?: ReactNode;
  compact?: boolean;
  statusLabels?: Record<TaskStatus, string>;
}

type TaskColumn = ListColumn<"status" | "project" | "people" | "due">;

export function TaskListView({
  tasks,
  footer,
  compact = false,
  statusLabels,
}: TaskListViewProps) {
  const t = useTranslations("App.Tasks");
  const columns: TaskColumn[] = [
    { id: "status", label: t("Filters.statusLabel"), className: "w-40" },
    {
      id: "project",
      label: t("Filters.projectLabel"),
      className: "hidden w-44 @4xl/list:table-cell",
    },
    {
      id: "people",
      label: t("List.columns.people"),
      className: "hidden w-28 @3xl/list:table-cell",
    },
    {
      id: "due",
      label: t("List.columns.due"),
      className: "hidden w-44 @2xl/list:table-cell",
    },
  ];

  return (
    <ListTable
      label={t("Page.heading")}
      title={t("List.columns.name")}
      columns={columns}
      footer={footer}
      compact={compact}
    >
      {tasks.map((task) => (
        <TaskListRow
          key={task.id}
          task={task}
          columns={columns}
          compact={compact}
          statusLabels={statusLabels}
        />
      ))}
    </ListTable>
  );
}

function TaskListRow({
  task,
  columns,
  compact,
  statusLabels,
}: {
  task: TaskWithCoworker;
  columns: readonly TaskColumn[];
  compact: boolean;
  statusLabels?: Record<TaskStatus, string>;
}) {
  const t = useTranslations("App.Tasks");
  const name = task.name.trim();

  return (
    <ListRow
      columns={columns}
      className="content-in"
      busy={task.isPending}
      // No page to open yet: the row is plain content until the create lands.
      href={task.isPending ? undefined : taskHref(task)}
      link={TaskDetailLink}
      lead={
        <>
          {/* The mark draws nothing for a Task without a priority. */}
          <ListTodo
            aria-hidden
            className="text-muted-foreground size-4 not-only:hidden"
          />
          <TaskPriorityMark priority={task.priority} />
        </>
      }
      title={
        name || <span className="text-muted-foreground">{t("noTitle")}</span>
      }
      sub={task.identifier}
      meta={
        <span className="flex shrink-0 items-center gap-2">
          <TaskMentionMark show={task.hasUnansweredMention} />
          <TaskPrivateIndicator visibility={task.visibility} />
          <span className="hidden items-center gap-2 @4xl/list:flex">
            <TaskSubtaskProgress progress={task.subtaskProgress} />
            {task.commentsCount > 0 ? (
              <span className="text-muted-foreground flex items-center gap-1">
                <MessageSquare className="size-3.5" aria-hidden />
                <span className="tabular-nums">{task.commentsCount}</span>
              </span>
            ) : null}
            {task.statusSince && !task.isPending ? (
              <TaskStatusAge
                status={task.status}
                statusSince={task.statusSince}
                stuckOnly
              />
            ) : null}
          </span>
          <span className="hidden max-w-36 overflow-x-clip @6xl/list:flex">
            <TaskTags
              tags={task.tags}
              showManualTopics={!compact}
              workspaceTags={task.workspaceTags}
              compact
              quiet
              inLink
            />
          </span>
        </span>
      }
      below={
        // Under the title: the lead and its gap, 30px.
        <div className="ps-7.5 empty:hidden not-empty:pb-1.5">
          <TaskResultMatch
            excerpt={task.resultMatch}
            // Three lines on a narrow list, so the matched words stay in view.
            className="line-clamp-3 @3xl/list:line-clamp-1"
          />
          <TaskOpenSubtasks task={task} />
        </div>
      }
      cells={{
        status: (
          <TaskStatusBadge
            status={task.status}
            label={statusLabels?.[task.status]}
            plain
          />
        ),
        project: task.project ? <ProjectName project={task.project} /> : null,
        people: (
          <TaskActorCluster
            assignee={task.assignee}
            participants={task.participants}
          />
        ),
        // One date, as on a board card: a scheduled Task says when it
        // starts, and that it is late only once it is.
        due: (
          <span className="flex min-w-0 items-center gap-2">
            {task.runAt ? <TaskRunAtBadge runAt={task.runAt} /> : null}
            {task.dueOn ? (
              <TaskDueBadge
                dueOn={task.dueOn}
                status={task.status}
                overdueOnly={!!task.runAt}
              />
            ) : null}
          </span>
        ),
      }}
    />
  );
}
