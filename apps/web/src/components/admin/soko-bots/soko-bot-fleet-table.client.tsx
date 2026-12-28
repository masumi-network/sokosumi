"use client";

import type {
  AdminSokoBotList,
  AdminSokoBotListItem,
} from "@sokosumi/core-client";
import { MessageSquare } from "lucide-react";
import Link from "next/link";
import { useFormatter, useTranslations } from "next-intl";
import { useId, useMemo, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { useDebouncedCallback } from "use-debounce";
import { PageSearchField } from "@/components/page-search-field";
import {
  SearchResultsLoadingBar,
  searchResultsClass,
} from "@/components/search-results-loading";
import { SokoBotStatusBadge } from "@/components/soko-bot/soko-bot-badges";
import { StatusBadge } from "@/components/soko-bot/status-badge";
import { Button } from "@/components/ui/button";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
} from "@/components/ui/holder-surface";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { listAdminSokoBotsAction } from "@/lib/actions/admin-soko-bots/action";
import { ADMIN_SOKO_BOTS_ROUTE } from "@/lib/soko-bot/constants";
import { cn } from "@/lib/utils";
import { previewSearchHits } from "@/lib/utils/page-search";

import { AdminDeleteAllCusos } from "./admin-delete-all-cusos.client";
import { attentionReasons } from "./fleet-health-summary";

interface SokoBotFleetTableProps {
  initialList: AdminSokoBotList;
  limit: number;
}

type FleetKind = "all" | "assistant" | "cmo";
const FLEET_KINDS = ["all", "assistant", "cmo"] as const;

function isFleetKind(value: string): value is FleetKind {
  return (FLEET_KINDS as readonly string[]).includes(value);
}

/** Never used, or switched off by its owner: rarely what an operator is after. */
function isDormant(item: AdminSokoBotListItem): boolean {
  return item.archivedAt !== null || item.turnCount === 0;
}

function lastActivityTime(item: AdminSokoBotListItem): number {
  return item.lastActivityAt ? new Date(item.lastActivityAt).getTime() : 0;
}

/**
 * Fleet table, most recently active first. Server-renders the first page; typing re-queries Core through
 * a server action (owner name/email/bot name) so the filter runs over the
 * whole fleet, not the loaded page.
 */
export function SokoBotFleetTable({
  initialList,
  limit,
}: SokoBotFleetTableProps) {
  const t = useTranslations("App.Admin.SokoBots.Fleet");
  const format = useFormatter();
  const [list, setList] = useState(initialList);
  const [search, setSearch] = useState("");
  // Query of the last request sent, and of the list that last landed.
  const [requestedQuery, setRequestedQuery] = useState("");
  const [listQuery, setListQuery] = useState("");
  const [kind, setKind] = useState<FleetKind>("all");
  const [showDormant, setShowDormant] = useState(false);
  const [showEvals, setShowEvals] = useState(false);
  const [listScope, setListScope] = useState<{
    kind: FleetKind;
    evals: boolean;
    query: string;
  }>({ kind: "all", evals: false, query: "" });
  const dormantSwitchId = useId();
  const evalsSwitchId = useId();
  const [isPending, startTransition] = useTransition();
  const latestRequestId = useRef(0);

  const reload = (
    query: string,
    nextKind: FleetKind,
    withEvals: boolean = showEvals,
  ) => {
    const requestId = ++latestRequestId.current;
    setRequestedQuery(query);
    startTransition(async () => {
      try {
        const result = await listAdminSokoBotsAction({
          query: query.trim() || undefined,
          limit,
          kind: nextKind,
          evals: withEvals ? "include" : "exclude",
        });
        if (requestId !== latestRequestId.current) return;
        if (!result.ok) {
          // A failed search ends the preview: the last rows show unfiltered.
          setListQuery(query);
          toast.error(result.error.message ?? t("loadError"));
          return;
        }
        setList(result.value);
        setListQuery(query);
        setListScope({
          kind: nextKind,
          evals: withEvals,
          query: query.trim(),
        });
      } catch {
        if (requestId !== latestRequestId.current) return;
        setListQuery(query);
        toast.error(t("loadError"));
      }
    });
  };
  const runSearch = useDebouncedCallback(
    (query: string) => reload(query, kind),
    300,
  );

  const loadedItems = useMemo(
    () =>
      previewSearchHits(
        list.items,
        search,
        search.trim() !== listQuery.trim(),
        (item) => ({
          primary: [item.name],
          secondary: [item.owner?.name, item.owner?.email],
        }),
      ),
    [list.items, search, listQuery],
  );
  const searching = isPending || search.trim() !== requestedQuery.trim();

  const dormantCount = list.items.filter(isDormant).length;
  // A search is a question about specific bots; answer it in full.
  const includeDormant = showDormant || search.trim().length > 0;
  const rows = useMemo(
    () =>
      loadedItems
        .filter((item) => includeDormant || !isDormant(item))
        .sort((a, b) => lastActivityTime(b) - lastActivityTime(a)),
    [loadedItems, includeDormant],
  );

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <PageSearchField
          value={search}
          onValueChange={(value) => {
            setSearch(value);
            runSearch(value);
          }}
          placeholder={t("searchPlaceholder")}
          loading={searching}
        />
        <ToggleGroup
          type="single"
          value={kind}
          onValueChange={(next) => {
            if (!isFleetKind(next)) return;
            runSearch.cancel();
            setKind(next);
            reload(search, next);
          }}
          aria-label={t("kindLabel")}
        >
          {FLEET_KINDS.map((option) => (
            <ToggleGroupItem key={option} value={option}>
              {t(`kind.${option}`)}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <div className="flex items-center gap-2">
          <Switch
            id={dormantSwitchId}
            checked={showDormant}
            onCheckedChange={setShowDormant}
            disabled={dormantCount === 0}
          />
          <Label
            htmlFor={dormantSwitchId}
            className="text-muted-foreground text-xs font-normal tabular-nums"
          >
            {t("showDormant", { count: dormantCount })}
          </Label>
        </div>
        <div className="flex items-center gap-2">
          <Switch
            id={evalsSwitchId}
            checked={showEvals}
            onCheckedChange={(checked) => {
              runSearch.cancel();
              setShowEvals(checked);
              reload(search, kind, checked);
            }}
          />
          <Label
            htmlFor={evalsSwitchId}
            className="text-muted-foreground text-xs font-normal"
          >
            {t("showEvals")}
          </Label>
        </div>
        {/* Deleting all Cusos never takes the eval lanes' Cusos with them. */}
        {!isPending &&
        kind === "cmo" &&
        !showEvals &&
        !search.trim() &&
        listScope.kind === "cmo" &&
        !listScope.evals &&
        listScope.query === "" &&
        list.total > 0 ? (
          <AdminDeleteAllCusos
            count={list.total}
            onDeleted={() => {
              runSearch.cancel();
              reload("", "cmo", false);
            }}
          />
        ) : null}
      </div>

      <div className={HOLDER_CLASS}>
        <div
          className={cn(HOLDER_ITEM_CLASS, "relative overflow-hidden")}
          aria-busy={isPending}
        >
          <SearchResultsLoadingBar loading={searching} />
          <Table className={searchResultsClass(searching)}>
            <TableHeader>
              <TableRow>
                <TableHead>{t("bot")}</TableHead>
                <TableHead>{t("owner")}</TableHead>
                <TableHead>{t("status")}</TableHead>
                <TableHead>{t("version")}</TableHead>
                <TableHead className="text-right">{t("turns")}</TableHead>
                <TableHead className="text-right">
                  {t("lastActivity")}
                </TableHead>
                <TableHead>
                  <span className="sr-only">{t("chat")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.length === 0 ? (
                <TableRow>
                  <TableCell
                    colSpan={7}
                    className="text-muted-foreground py-8 text-center text-sm"
                  >
                    {t("empty")}
                  </TableCell>
                </TableRow>
              ) : (
                rows.map((item) => (
                  <TableRow key={item.id}>
                    <TableCell>
                      <Link
                        href={`${ADMIN_SOKO_BOTS_ROUTE}/${item.id}`}
                        className="font-medium underline-offset-4 hover:underline"
                      >
                        {item.name ?? t("unnamed")}
                      </Link>
                      {item.kind === "cmo" ? (
                        <StatusBadge tone="neutral" className="ml-2">
                          {t("cmoBadge")}
                        </StatusBadge>
                      ) : null}
                      {item.evalLane ? (
                        <StatusBadge tone="warning" className="ml-2">
                          {t("evalBadge")}
                        </StatusBadge>
                      ) : null}
                    </TableCell>
                    <TableCell>
                      <span className="block truncate">
                        {item.owner?.name ?? "—"}
                      </span>
                      <span className="text-muted-foreground block truncate text-xs">
                        {item.owner?.email}
                      </span>
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <SokoBotStatusBadge status={item.status} />
                        {item.archivedAt ? (
                          <StatusBadge tone="neutral">
                            {t("archived")}
                          </StatusBadge>
                        ) : null}
                        {item.outOfCredits ? (
                          <StatusBadge tone="danger">
                            {t("outOfCredits")}
                          </StatusBadge>
                        ) : null}
                        {attentionReasons(item).map((reason) =>
                          reason.kind === "failures" ||
                          reason.kind === "pending" ? (
                            <StatusBadge
                              key={reason.kind}
                              tone={
                                reason.kind === "failures"
                                  ? "danger"
                                  : "warning"
                              }
                            >
                              {t(reason.kind, { count: reason.count })}
                            </StatusBadge>
                          ) : null,
                        )}
                      </div>
                    </TableCell>
                    <TableCell>
                      {item.versionId ? (
                        <StatusBadge tone="neutral">
                          {item.versionId}
                        </StatusBadge>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {item.turnCount}
                    </TableCell>
                    <TableCell className="text-muted-foreground text-right text-xs tabular-nums">
                      {item.lastActivityAt
                        ? format.dateTime(item.lastActivityAt, "dateTimeShort")
                        : "—"}
                    </TableCell>
                    <TableCell className="text-right">
                      <Button asChild variant="ghost" size="sm">
                        <Link href={`${ADMIN_SOKO_BOTS_ROUTE}/${item.id}/chat`}>
                          <MessageSquare aria-hidden className="size-3.5" />
                          {t("chat")}
                        </Link>
                      </Button>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
      </div>
    </div>
  );
}
