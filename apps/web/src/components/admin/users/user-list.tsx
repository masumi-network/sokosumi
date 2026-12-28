"use client";

import Link from "next/link";
import { useFormatter, useTranslations } from "next-intl";
import { useMemo, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { useDebouncedCallback } from "use-debounce";
import { ImpersonateUserDialog } from "@/components/admin/users/impersonate-user-dialog";
import { PageSearchField } from "@/components/page-search-field";
import {
  SearchResultsLoadingBar,
  searchResultsClass,
} from "@/components/search-results-loading";
import { Badge } from "@/components/ui/badge";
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
import { listAdminUsersAction } from "@/lib/actions/admin-users/action";
import type {
  AdminUserOverviewItem,
  AdminUserOverviewPage,
} from "@/lib/services/admin-user.service";
import { cn } from "@/lib/utils";
import { formatCreditsForDisplay } from "@/lib/utils/credits";
import { previewSearchHits } from "@/lib/utils/page-search";

interface UserListProps {
  initialPage: AdminUserOverviewPage;
}

/**
 * Searchable admin list of all users. The page server-renders the first
 * (unfiltered) page as `initialPage`; the search input re-fetches through a
 * server action so the name/email filter runs against the full user table,
 * and "load more" appends the next cursor page for the active query.
 */
export function UserList({ initialPage }: UserListProps) {
  const t = useTranslations("App.Admin.Users.UserList");
  const formatter = useFormatter();

  const [users, setUsers] = useState<AdminUserOverviewItem[]>(
    initialPage.users,
  );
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
        const result = await listAdminUsersAction({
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
        setUsers((current) =>
          cursor ? [...current, ...result.value.users] : result.value.users,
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

  const shownUsers = useMemo(
    () =>
      previewSearchHits(
        users,
        search,
        search.trim() !== rowsQuery.trim(),
        (user) => ({ primary: [user.name, user.email] }),
      ),
    [users, search, rowsQuery],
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

      {!searching && shownUsers.length === 0 ? (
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
                  <TableHead className="pl-4">{t("user")}</TableHead>
                  <TableHead className="text-right">{t("credits")}</TableHead>
                  <TableHead>{t("subscription")}</TableHead>
                  <TableHead className="text-right">
                    {t("startedTasks")}
                  </TableHead>
                  <TableHead>{t("registered")}</TableHead>
                  <TableHead className="pr-4 text-right">
                    {t("actions")}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {shownUsers.map((user) => (
                  <TableRow key={user.id}>
                    <TableCell className="pl-4">
                      <Link
                        href={`/admin/users/${encodeURIComponent(user.id)}`}
                        className="flex flex-col hover:underline"
                      >
                        <span className="font-medium">{user.name}</span>
                        <span className="text-muted-foreground text-xs">
                          {user.email}
                        </span>
                      </Link>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatter.number(formatCreditsForDisplay(user.credits))}
                    </TableCell>
                    <TableCell>
                      {user.subscriptionPlan ? (
                        <span className="flex items-center gap-2">
                          <span>{user.subscriptionPlan}</span>
                          {user.subscriptionStatus ? (
                            <Badge
                              variant={
                                user.subscriptionStatus === "active"
                                  ? "default"
                                  : "secondary"
                              }
                            >
                              {user.subscriptionStatus}
                            </Badge>
                          ) : null}
                        </span>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatter.number(user.startedTaskCount)}
                    </TableCell>
                    <TableCell>
                      {formatter.dateTime(user.createdAt, {
                        dateStyle: "medium",
                      })}
                    </TableCell>
                    <TableCell className="pr-4 text-right">
                      {user.isAdmin ? null : (
                        <ImpersonateUserDialog
                          userId={user.id}
                          name={user.name}
                          email={user.email}
                        />
                      )}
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
