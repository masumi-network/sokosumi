"use client";

import Link from "next/link";
import { useFormatter, useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import {
  getTaskStatusLabel,
  TaskStatusBadge,
} from "@/app/tasks/components/task-status-badge";
import {
  usePageListSearch,
  usePageSearchControl,
  usePageSearchPagination,
} from "@/components/page-list-search";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { listDeveloperTasksAction } from "@/lib/actions/developer-tasks/action";
import type {
  DeveloperTaskListPage,
  DeveloperTaskListRow,
} from "@/lib/services/developer-task.service";

import { formatDeveloperTaskCoworkerNames } from "./format-coworker-names";

interface DeveloperTaskListProps {
  initialPage: DeveloperTaskListPage;
}

export function DeveloperTaskList({ initialPage }: DeveloperTaskListProps) {
  const t = useTranslations("App.Developer.Tasks.List");
  const tSearch = useTranslations("App.PageSearch");
  const formatter = useFormatter();
  const { query, clear } = usePageSearchControl();

  const [tasks, setTasks] = useState<DeveloperTaskListRow[]>(initialPage.tasks);
  const [total, setTotal] = useState(initialPage.total);
  const [nextCursor, setNextCursor] = useState(initialPage.nextCursor);
  const [isPending, startTransition] = useTransition();

  function handleLoadMore() {
    if (!nextCursor) {
      return;
    }

    startTransition(async () => {
      const result = await listDeveloperTasksAction({ cursor: nextCursor });
      if (!result.ok) {
        toast.error(result.error.message ?? t("loadFailed"));
        return;
      }

      setTasks((current) => [...current, ...result.value.tasks]);
      setTotal(result.value.total);
      setNextCursor(result.value.nextCursor);
    });
  }

  usePageSearchPagination(nextCursor, isPending, handleLoadMore);
  const visibleTasks = usePageListSearch(tasks, (task) => ({
    primary: [task.name, task.id],
    secondary: [
      getTaskStatusLabel(task.status),
      formatDeveloperTaskCoworkerNames(task.assignee, task.creatorCoworker),
      task.owner?.name,
      task.owner?.email,
      task.organization?.name ?? t("personalWorkspace"),
    ],
  }));

  return (
    <div className="space-y-4">
      <p className="text-muted-foreground text-sm tabular-nums">
        {t("totalCount", { count: total })}
      </p>

      {tasks.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t("empty")}</p>
      ) : (
        <div
          className="bg-background overflow-hidden rounded-lg border"
          aria-busy={isPending}
        >
          <Table>
            <TableHeader className="bg-card-background">
              <TableRow>
                <TableHead className="pl-4">{t("task")}</TableHead>
                <TableHead>{t("status")}</TableHead>
                <TableHead>{t("coworkers")}</TableHead>
                <TableHead>{t("owner")}</TableHead>
                <TableHead className="pr-4">{t("updated")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {visibleTasks.length === 0 ? (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={5} className="py-8 text-center">
                    <div className="flex flex-col items-center gap-3">
                      <p className="text-muted-foreground text-sm">
                        {tSearch("noMatches")}
                      </p>
                      {query && clear ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={clear}
                        >
                          {tSearch("clear")}
                        </Button>
                      ) : null}
                    </div>
                  </TableCell>
                </TableRow>
              ) : (
                visibleTasks.map((task) => {
                  const coworkerNames = formatDeveloperTaskCoworkerNames(
                    task.assignee,
                    task.creatorCoworker,
                  );

                  return (
                    <TableRow key={task.id}>
                      <TableCell className="pl-4">
                        <Link
                          href={`/developer/tasks/${task.id}`}
                          className="flex flex-col"
                        >
                          <span className="font-medium hover:underline">
                            {task.name}
                          </span>
                          <span className="text-muted-foreground text-xs">
                            {task.id}
                          </span>
                        </Link>
                      </TableCell>
                      <TableCell>
                        <TaskStatusBadge status={task.status} />
                      </TableCell>
                      <TableCell>
                        {coworkerNames ? (
                          coworkerNames
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </TableCell>
                      <TableCell>
                        <span className="flex flex-col">
                          {task.owner ? (
                            <>
                              <span>{task.owner.name}</span>
                              <span className="text-muted-foreground text-xs">
                                {task.owner.email}
                              </span>
                            </>
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                          <span className="text-muted-foreground text-xs">
                            {task.organization?.name ?? t("personalWorkspace")}
                          </span>
                        </span>
                      </TableCell>
                      <TableCell className="pr-4">
                        {formatter.dateTime(task.updatedAt, {
                          dateStyle: "medium",
                        })}
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        </div>
      )}

      {nextCursor ? (
        <div className="flex justify-center">
          <Button
            variant="outline"
            onClick={handleLoadMore}
            disabled={isPending}
          >
            {t("loadMore")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
