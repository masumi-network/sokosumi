"use client";

import Link from "next/link";
import { useFormatter, useTranslations } from "next-intl";
import { useMemo, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { useDebouncedCallback } from "use-debounce";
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
import { listAdminOrganizationsAction } from "@/lib/actions/admin-organizations/action";
import type {
  AdminOrganizationOverviewItem,
  AdminOrganizationOverviewPage,
} from "@/lib/services/admin-organization.service";
import { cn } from "@/lib/utils";
import { previewSearchHits } from "@/lib/utils/page-search";

interface OrganizationListProps {
  initialPage: AdminOrganizationOverviewPage;
}

export function OrganizationList({ initialPage }: OrganizationListProps) {
  const t = useTranslations("App.Admin.Organizations.OrganizationList");
  const formatter = useFormatter();

  const [organizations, setOrganizations] = useState<
    AdminOrganizationOverviewItem[]
  >(initialPage.organizations);
  const [total, setTotal] = useState(initialPage.total);
  const [nextCursor, setNextCursor] = useState(initialPage.nextCursor);
  const [search, setSearch] = useState("");
  const [activeQuery, setActiveQuery] = useState("");
  // The query the shown rows belong to; lags activeQuery until the result lands.
  const [rowsQuery, setRowsQuery] = useState("");
  const [isPending, startTransition] = useTransition();
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const latestRequestId = useRef(0);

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
        const result = await listAdminOrganizationsAction({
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
        setOrganizations((current) =>
          cursor
            ? [...current, ...result.value.organizations]
            : result.value.organizations,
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

  const shownOrganizations = useMemo(
    () =>
      previewSearchHits(
        organizations,
        search,
        search.trim() !== rowsQuery.trim(),
        (organization) => ({ primary: [organization.name, organization.slug] }),
      ),
    [organizations, search, rowsQuery],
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

      {!searching && shownOrganizations.length === 0 ? (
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
                  <TableHead className="pl-4">{t("organization")}</TableHead>
                  <TableHead className="text-right">{t("members")}</TableHead>
                  <TableHead>{t("billing")}</TableHead>
                  <TableHead>{t("subscription")}</TableHead>
                  <TableHead className="pr-4">{t("created")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {shownOrganizations.map((organization) => (
                  <TableRow key={organization.id}>
                    <TableCell className="pl-4">
                      <Link
                        href={`/admin/organizations/${organization.slug}`}
                        className="flex flex-col hover:underline"
                      >
                        <span className="font-medium">{organization.name}</span>
                        <span className="text-muted-foreground text-xs">
                          {organization.slug}
                        </span>
                      </Link>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatter.number(organization.memberCount)}
                    </TableCell>
                    <TableCell>
                      <span className="flex flex-col">
                        <span>{organization.billingPlan}</span>
                        <span className="text-muted-foreground text-xs">
                          {t("seats", { count: organization.purchasedSeats })}
                        </span>
                      </span>
                    </TableCell>
                    <TableCell>
                      {organization.subscriptionPlan ? (
                        <span className="flex items-center gap-2">
                          <span>{organization.subscriptionPlan}</span>
                          {organization.subscriptionStatus ? (
                            <Badge
                              variant={
                                organization.subscriptionStatus === "active"
                                  ? "default"
                                  : "secondary"
                              }
                            >
                              {organization.subscriptionStatus}
                            </Badge>
                          ) : null}
                        </span>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </TableCell>
                    <TableCell className="pr-4">
                      {formatter.dateTime(organization.createdAt, {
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
