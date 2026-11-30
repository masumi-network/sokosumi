import type { PublicSharedProject } from "@sokosumi/core-client";
import { getFormatter, getTranslations } from "next-intl/server";

import { APP_MAIN_MOBILE_PT_CLASS } from "@/app/components/app-shell-safe-area";
import { TaskStatusBadge } from "@/app/tasks/components/task-status-badge";
import { DUE_DAY_FORMAT, dueDayDate } from "@/app/tasks/utils/task-due";
import { buildTaskStatusLabels } from "@/app/tasks/utils/task-status-labels";
import { HOLDER_CLASS } from "@/components/ui/holder-surface";
import { cn } from "@/lib/utils";

/**
 * A client's read-only view of a Project: its name and, per public Task, the
 * name, status and due day. Core sends nothing more.
 */
export async function SharedProjectView({
  project,
}: {
  project: PublicSharedProject;
}) {
  const [formatter, t, tDue, tStatus] = await Promise.all([
    getFormatter(),
    getTranslations("Share.Projects.Page"),
    getTranslations("App.Tasks.Due"),
    getTranslations("App.Tasks.Filters.statusOptions"),
  ]);
  const statusLabels = buildTaskStatusLabels((key) => tStatus(key));

  return (
    <div className={cn("w-full space-y-4 md:pt-4", APP_MAIN_MOBILE_PT_CLASS)}>
      <div className="space-y-1">
        <p className="text-muted-foreground text-xs font-medium">
          {t("eyebrow")}
        </p>
        <h1 className="text-2xl font-semibold text-balance">{project.name}</h1>
        {project.taskCount > 0 ? (
          <p className="text-muted-foreground text-sm tabular-nums">
            {t("progress", {
              done: project.doneTaskCount,
              total: project.taskCount,
            })}
          </p>
        ) : null}
      </div>
      <div className={HOLDER_CLASS}>
        {project.tasks.length === 0 ? (
          <p className="bg-background text-muted-foreground rounded-lg border p-4 text-sm">
            {t("empty")}
          </p>
        ) : (
          <ul className="bg-background divide-y rounded-lg border">
            {project.tasks.map((task) => (
              <li
                key={task.id}
                className="flex flex-wrap items-center gap-x-4 gap-y-1 p-3 sm:flex-nowrap"
              >
                {/* Phones: the name takes its own line, status and due day sit under it. */}
                <span className="min-w-0 basis-full text-sm break-words sm:basis-0 sm:flex-1">
                  {task.name}
                </span>
                <TaskStatusBadge
                  status={task.status}
                  label={statusLabels[task.status]}
                />
                <span className="text-muted-foreground shrink-0 text-xs tabular-nums sm:w-28 sm:text-right">
                  {task.dueOn ? (
                    <time dateTime={task.dueOn}>
                      {tDue("due", {
                        date: formatter.dateTime(
                          dueDayDate(task.dueOn),
                          DUE_DAY_FORMAT,
                        ),
                      })}
                    </time>
                  ) : (
                    tDue("none")
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
        {project.tasks.length < project.taskCount ? (
          <p className="text-muted-foreground p-2 text-xs tabular-nums">
            {t("limited", {
              shown: project.tasks.length,
              total: project.taskCount,
            })}
          </p>
        ) : null}
      </div>
    </div>
  );
}
