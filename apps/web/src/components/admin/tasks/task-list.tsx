"use client";

import Link from "next/link";
import { useFormatter, useTranslations } from "next-intl";
import { useMemo, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { useDebouncedCallback } from "use-debounce";

import { TaskStatusBadge } from "@/app/tasks/components/task-status-badge";
import { PageSearchField } from "@/components/page-search-field";
import {
  SearchResultsLoadingBar,
  searchResultsClass,
} from "@/components/search-results-loading";
import { Button } from "@/components/ui/button";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
} from "@/components/ui/holder-surface";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { getEnvPublicConfig } from "@/config/env.public";
import { listAdminTasksAction } from "@/lib/actions/admin-tasks/action";
import type {
  AdminTaskListItem,
  AdminTaskListPage,
} from "@/lib/services/admin-task.service";
import { cn } from "@/lib/utils";
import { previewSearchHits } from "@/lib/utils/page-search";

interface TaskListProps {
  initialPage: AdminTaskListPage;
}

/**
 * Searchable admin list of all tasks. The page server-renders the first
 * (unfiltered) page as `initialPage`; the search input re-fetches through a
 * server action so the task/user/organization filter runs against the full
 * task table, and "load more" appends the next cursor page for the active
 * query.
 */
export function TaskList({ initialPage }: TaskListProps) {
  const t = useTranslations("App.Admin.Tasks.TaskList");
  const formatter = useFormatter();

  const [tasks, setTasks] = useState<AdminTaskListItem[]>(initialPage.tasks);
  const [total, setTotal] = useState(initialPage.total);
  const [nextCursor, setNextCursor] = useState(initialPage.nextCursor);
  const [search, setSearch] = useState("");
  // The query the current list was fetched with. "Load more" must use this,
  // not the live input value: between a keystroke and the debounce firing the
  // input no longer matches the list, and mixing the new text with the old
  // query's cursor would splice two different result sets.
  const [activeQuery, setActiveQuery] = useState("");
  // The query the shown rows belong to; lags activeQuery until the result lands.
  const [rowsQuery, setRowsQuery] = useState("");
  const [isPending, startTransition] = useTransition();
  const [isLoadingMore, setIsLoadingMore] = useState(false);

  // Monotonic id so out-of-order responses from rapid typing are ignored —
  // only the latest request is allowed to update the list.
  const latestRequestId = useRef(0);

  // Without a cursor the result replaces the list (new search); with a cursor
  // it appends the next page for the active query.
  function fetchPage(query: string, cursor?: string) {
    const requestId = ++latestRequestId.current;
    if (!cursor) {
      setActiveQuery(query);
      setIsLoadingMore(false);
    } else {
      setIsLoadingMore(true);
    }
    startTransition(async () => {
      try {
        const result = await listAdminTasksAction({
          query: query.trim() || undefined,
          cursor,
        });
        if (requestId !== latestRequestId.current) {
          return;
        }
        if (!result.ok) {
          // A failed search ends the preview: the last rows show unfiltered.
          if (!cursor) setRowsQuery(query);
          toast.error(result.error.message ?? t("loadError"));
          return;
        }
        if (!cursor) {
          setRowsQuery(query);
        }
        setTasks((current) =>
          cursor ? [...current, ...result.value.tasks] : result.value.tasks,
        );
        setTotal(result.value.total);
        setNextCursor(result.value.nextCursor);
      } catch {
        if (requestId !== latestRequestId.current) {
          return;
        }
        if (!cursor) {
          setRowsQuery(query);
        }
        toast.error(t("loadError"));
      } finally {
        if (requestId === latestRequestId.current) {
          setIsLoadingMore(false);
        }
      }
    });
  }

  const debouncedSearch = useDebouncedCallback(
    (value: string) => fetchPage(value),
    getEnvPublicConfig().NEXT_PUBLIC_KEYBOARD_INPUT_DEBOUNCE_TIME,
  );

  function handleSearchChange(value: string) {
    setSearch(value);
    debouncedSearch(value);
  }

  function handleLoadMore() {
    if (!nextCursor || isPending) {
      return;
    }
    debouncedSearch.cancel();
    fetchPage(activeQuery, nextCursor);
  }

  const shownTasks = useMemo(
    () =>
      previewSearchHits(
        tasks,
        search,
        search.trim() !== rowsQuery.trim(),
        (task) => ({
          primary: [task.name, task.id],
          secondary: [
            task.owner?.name,
            task.owner?.email,
            task.organization?.name,
          ],
        }),
      ),
    [tasks, search, rowsQuery],
  );
  const searching = isPending || search.trim() !== activeQuery.trim();
  // Only a new search fades the rows; Load more leaves them as they are.
  const rowsStale = search.trim() !== rowsQuery.trim();

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <PageSearchField
          value={search}
          onValueChange={handleSearchChange}
          placeholder={t("searchPlaceholder")}
          loading={searching}
        />
        <p className="text-muted-foreground text-sm tabular-nums">
          {t("totalCount", { count: total })}
        </p>
      </div>

      {!searching && shownTasks.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t("empty")}</p>
      ) : (
        <div className={HOLDER_CLASS}>
          <div
            className={cn(HOLDER_ITEM_CLASS, "relative overflow-hidden")}
            aria-busy={isPending}
          >
            <SearchResultsLoadingBar loading={rowsStale} />
            <Table className={searchResultsClass(rowsStale)}>
              <TableHeader className="bg-card-background">
                <TableRow>
                  <TableHead className="pl-4">{t("task")}</TableHead>
                  <TableHead>{t("user")}</TableHead>
                  <TableHead>{t("organization")}</TableHead>
                  <TableHead>{t("status")}</TableHead>
                  <TableHead className="pr-4">{t("created")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {shownTasks.map((task) => (
                  <TableRow key={task.id}>
                    <TableCell className="pl-4">
                      <Link
                        href={`/admin/tasks/${task.id}`}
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
                      </span>
                    </TableCell>
                    <TableCell>
                      {task.organization ? (
                        task.organization.name
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </TableCell>
                    <TableCell>
                      <TaskStatusBadge status={task.status} />
                    </TableCell>
                    <TableCell className="pr-4">
                      {formatter.dateTime(task.createdAt, {
                        dateStyle: "medium",
                      })}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </div>
      )}

      {nextCursor ? (
        <div className="flex justify-center">
          <Button
            variant="outline"
            onClick={handleLoadMore}
            loading={isLoadingMore}
            disabled={isPending && !isLoadingMore}
          >
            {t("loadMore")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
