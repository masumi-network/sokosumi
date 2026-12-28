import { ListTodo } from "lucide-react";
import { TaskDetailLink } from "@/app/tasks/components/task-detail-link";
import { TaskDueBadge } from "@/app/tasks/components/task-due-badge";
import { TaskActorCluster } from "@/app/tasks/components/task-meta";
import { TaskPriorityMark } from "@/app/tasks/components/task-priority-mark";
import { TaskPrivateIndicator } from "@/app/tasks/components/task-private-indicator";
import { TaskStatusBadge } from "@/app/tasks/components/task-status-badge";
import type { TaskWithCoworker } from "@/app/tasks/types/task-board";
import { taskHref } from "@/app/tasks/utils/task-href";
import { type ListColumn, ListRow, ListTable } from "@/components/list-table";
import type { TaskStatus } from "@/lib/types/core-dto";

import { ProjectOverviewSection } from "./project-overview-section";

/** This Project's Tasks, most recently changed first, as the Tasks list draws them. */
export function ProjectTasks({
  projectId,
  tasks,
  hasMore,
  statusLabels,
  labels,
}: {
  projectId: string;
  tasks: TaskWithCoworker[];
  hasMore: boolean;
  statusLabels: Record<TaskStatus, string>;
  labels: {
    title: string;
    empty: string;
    viewAll: string;
    name: string;
    noTitle: string;
    status: string;
    people: string;
    due: string;
  };
}) {
  const columns: ListColumn<"status" | "people" | "due">[] = [
    { id: "status", label: labels.status, className: "w-36" },
    {
      id: "people",
      label: labels.people,
      className: "hidden w-36 @3xl/list:table-cell",
    },
    {
      id: "due",
      label: labels.due,
      className: "hidden w-48 @xl/list:table-cell",
    },
  ];
  // The default scope names a view, so a saved one does not hide these Tasks.
  const href = `/tasks?${new URLSearchParams({ projectId, scope: "workspace" }).toString()}`;

  return (
    <ProjectOverviewSection
      testId="project-tasks"
      title={labels.title}
      count={hasMore ? undefined : tasks.length}
      link={tasks.length ? { href, label: labels.viewAll } : undefined}
      empty={tasks.length ? null : labels.empty}
    >
      <ListTable label={labels.title} title={labels.name} columns={columns}>
        {tasks.map((task) => (
          <ListRow
            key={task.id}
            columns={columns}
            href={taskHref(task)}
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
            title={task.name.trim() || labels.noTitle}
            meta={<TaskPrivateIndicator visibility={task.visibility} />}
            cells={{
              status: (
                <TaskStatusBadge
                  status={task.status}
                  label={statusLabels[task.status]}
                  plain
                />
              ),
              people: (
                <TaskActorCluster
                  assignee={task.assignee}
                  participants={task.participants}
                />
              ),
              due: task.dueOn ? (
                <TaskDueBadge dueOn={task.dueOn} status={task.status} />
              ) : null,
            }}
          />
        ))}
      </ListTable>
    </ProjectOverviewSection>
  );
}
