"use client";

import type { TaskStatus } from "@sokosumi/core-client";
import { Archive, SearchX } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";
import { TaskStatusBadge } from "@/app/tasks/components/task-status-badge";
import { unmarkTaskArchived } from "@/app/tasks/utils/archived-task-ids";
import { taskHref } from "@/app/tasks/utils/task-href";
import { PageEmpty } from "@/components/common/page-empty";
import { Button } from "@/components/ui/button";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
} from "@/components/ui/holder-surface";
import { taskClientService } from "@/lib/services/task.client";
import { cn } from "@/lib/utils";
import { restoredMessageKey } from "./restored-message-key";

export interface ArchivedTaskRow {
  id: string;
  identifier: string | null;
  name: string;
  status: TaskStatus;
  /** Project name; null when the Task has none. */
  project: string | null;
  /** Archive date, already formatted for the viewer. */
  archivedOn: string | null;
}

export function ArchivedTasksList({
  tasks,
  total,
  query,
}: {
  tasks: ArchivedTaskRow[];
  /** Core's count of all matches; `tasks` is the latest page of them. */
  total: number;
  /** The search that produced `tasks`, if any. */
  query?: string;
}) {
  const t = useTranslations("App.Tasks.Archived");
  const tSearch = useTranslations("App.PageSearch");
  const tStatus = useTranslations("App.Tasks.Filters.statusOptions");
  const router = useRouter();
  // Restored here; hidden until the refreshed list no longer has them.
  const [restoredIds, setRestoredIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  // New rows from the server (a refresh or a new search): an id they no
  // longer list is confirmed restored, so stop hiding it. Restored rows from
  // the last search go, and one archived again later shows again.
  const [seenTasks, setSeenTasks] = useState(tasks);
  if (seenTasks !== tasks) {
    setSeenTasks(tasks);
    setRestoredIds(
      (current) =>
        new Set(tasks.map((task) => task.id).filter((id) => current.has(id))),
    );
  }
  const rows = tasks.filter((task) => !restoredIds.has(task.id));
  // Rows still in this page but restored count off the total too. Core reads
  // rows and count apart, so never claim fewer matches than rows shown.
  const matches = Math.max(total - (tasks.length - rows.length), rows.length);
  // Several restores can run at once. A row stays in place until its answer:
  // a row that left on click would put the next Restore under the pointer.
  const [restoringIds, setRestoringIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  async function handleRestore(task: ArchivedTaskRow) {
    setRestoringIds((current) => new Set(current).add(task.id));
    try {
      const status = await taskClientService.restore(task.id);
      // The board hides ids archived in this tab; let it show this one again.
      unmarkTaskArchived(task.id);
      setRestoredIds((current) => new Set(current).add(task.id));
      toast.success(
        t(restoredMessageKey(task.status, status), { name: task.name }),
        {
          action: {
            label: t("open"),
            onClick: () => router.push(taskHref(task)),
          },
        },
      );
      router.refresh();
    } catch {
      toast.error(t("restoreError"));
    } finally {
      setRestoringIds((current) => {
        const next = new Set(current);
        next.delete(task.id);
        return next;
      });
    }
  }

  return (
    <>
      {/* Stays mounted across searches so screen readers hear each new count. */}
      <p
        role="status"
        className={cn(
          "text-muted-foreground -mt-2 text-sm wrap-anywhere",
          // The empty list already says "no matches" on screen, and without
          // a search there is no line to show.
          (rows.length === 0 || !query) && "sr-only",
        )}
      >
        {query
          ? matches > rows.length
            ? t("searchResultsLimited", {
                shown: rows.length,
                total: matches,
                query,
              })
            : t("searchResults", { count: matches, query })
          : null}
      </p>
      {/* Fades in alone: the loading shell already drew the heading and search. */}
      <div className={cn(HOLDER_CLASS, "content-in flex flex-col gap-2")}>
        {rows.length === 0 ? (
          // `first` also for a search: the line above already announces it.
          <PageEmpty
            kind="first"
            icon={query ? SearchX : Archive}
            className="wrap-anywhere"
            title={query ? tSearch("noMatches") : t("emptyTitle")}
            description={
              query ? t("noMatches", { query }) : t("emptyDescription")
            }
          />
        ) : (
          <>
            <p className="text-muted-foreground px-2 pt-1 text-xs">
              {t("draftNote")}
            </p>
            <ul className="flex flex-col gap-2">
              {rows.map((task) => (
                <li
                  key={task.id}
                  className={cn(
                    HOLDER_ITEM_CLASS,
                    "flex items-start gap-3 px-3 py-2 md:items-center",
                  )}
                >
                  <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                    {/* The title gets the row's width; the status rides
                        with the meta line so it never wraps alone. */}
                    <Link
                      href={`/tasks/archived/${task.id}`}
                      className="line-clamp-2 min-w-0 text-sm font-medium wrap-anywhere hover:underline"
                    >
                      {task.identifier ? (
                        <>
                          <span className="text-muted-foreground me-1 tabular-nums">
                            {task.identifier}
                          </span>{" "}
                        </>
                      ) : null}
                      {task.name}
                    </Link>
                    <div className="flex min-w-0 items-start gap-2">
                      <TaskStatusBadge
                        status={task.status}
                        label={tStatus(task.status)}
                        className="w-fit shrink-0 rounded-sm"
                      />
                      <p className="text-muted-foreground min-w-0 flex-1 pt-0.5 text-xs wrap-anywhere">
                        {task.project ?? t("noProject")}
                        {task.archivedOn
                          ? ` · ${t("archivedOn", { date: task.archivedOn })}`
                          : null}
                      </p>
                    </div>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-10 md:h-8"
                    loading={restoringIds.has(task.id)}
                    onClick={() => handleRestore(task)}
                    aria-label={t("restoreNamed", { name: task.name })}
                  >
                    {t("restore")}
                  </Button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </>
  );
}
