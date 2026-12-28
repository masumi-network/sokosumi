"use client";
import type {
  DataTable,
  TableColumn,
  TableRow,
  TableView,
} from "@sokosumi/core-client";
import { encodeTableCsv, tableCount } from "@sokosumi/utils";
import {
  type InfiniteData,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  AlignJustify,
  ArrowLeft,
  Bot,
  ChevronLeft,
  FolderKanban,
  History,
  MoreHorizontal,
  RotateCcw,
  Search,
  Table2,
  X,
} from "lucide-react";
import Link from "next/link";
import { useFormatter, useTranslations } from "next-intl";
import { useQueryState } from "nuqs";
import { useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { ProjectScopeMenu } from "@/app/components/project-scope/project-scope-menu";
import { useSelectedScopeProject } from "@/app/components/project-scope/use-scope-projects";
import { EmptyState } from "@/components/common/empty-state";
import { RecordOpen } from "@/components/record-open";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useEventListener } from "@/hooks/effects/use-event-listener";
import { useSession } from "@/lib/auth/auth.client";
import { dataTableService } from "@/lib/services/data-table.client";
import { cn } from "@/lib/utils";
import { withEditableTextSize } from "@/lib/utils/editable-text-size";
import { moveIdToSlot } from "@/lib/utils/move-id";
import { SheetFilterDialog } from "./sheet-filter-dialog";
import { SheetGrid } from "./sheet-grid";
import { cellSelection } from "./sheet-selection";
import { SheetStatus } from "./sheet-status";
import { TableAppendCsv } from "./table-append-csv";
import { TableColumnDialog } from "./table-column-dialog";
import { tableRows } from "./table-csv";
import { TableFindReplace } from "./table-find-replace";
import { columnWidth } from "./table-layout";
import { createTableMutations, isTableRejection } from "./table-mutations";
import {
  parseTableInput,
  tableError,
  tableHistoryText,
  tableValueText,
} from "./table-value";
import { encodeTableXlsx } from "./table-xlsx";
import { useColumnLayout } from "./use-column-layout";
import { useSheet } from "./use-sheet";

function useOnline() {
  return useSyncExternalStore(
    (notify) => {
      window.addEventListener("online", notify);
      window.addEventListener("offline", notify);
      return () => {
        window.removeEventListener("online", notify);
        window.removeEventListener("offline", notify);
      };
    },
    () => navigator.onLine,
    () => true,
  );
}

export function TableEditor({ id }: { id: string }) {
  const t = useTranslations("App.Tables");
  const { data: session } = useSession();
  const workspaceId = session?.session.activeOrganizationId ?? null;
  const table = useQuery({
    enabled: !!session,
    queryKey: ["data-table", id, workspaceId],
    queryFn: () => dataTableService.get(id),
    // A missing or forbidden table does not come back by asking again.
    retry: (failures, error) => !isTableRejection(error) && failures < 3,
    // Poll only a table that loaded. TanStack puts a query without data back
    // to pending on every refetch, so polling a failed load kept the error
    // hidden behind "Loading…" for as long as the page stayed open.
    refetchInterval: (query) => (query.state.data ? 5000 : false),
  });
  const [viewId, setViewId] = useQueryState("view");
  if (!session || table.isPending)
    return (
      <p role="status" className="p-6 text-sm">
        {t("loading")}
      </p>
    );
  if (!table.data)
    return (
      <EmptyState
        messageRole="alert"
        icon={Table2}
        title={t("openFailed")}
        description={tableError(table.error, t)}
        action={
          <div className="flex flex-wrap justify-center gap-2">
            <Button asChild variant="outline" className="min-h-11 md:min-h-10">
              <Link href="/tables">
                <ArrowLeft aria-hidden />
                {t("backToFiles")}
              </Link>
            </Button>
            {/* Only a failed request is worth repeating. */}
            {!isTableRejection(table.error) && (
              <Button
                className="min-h-11 md:min-h-10"
                onClick={() => void table.refetch()}
              >
                {t("retry")}
              </Button>
            )}
          </div>
        }
      />
    );
  const view = table.data.views.find((view) => view.id === viewId);
  return (
    <>
      <RecordOpen
        kind="table"
        id={id}
        userId={session.user.id}
        organizationId={workspaceId}
      />
      <TableWorkspace
        key={`${workspaceId}:${id}:${viewId ?? "default"}`}
        table={table.data}
        view={view}
        onViewChange={(id) => void setViewId(id)}
      />
    </>
  );
}
function TableWorkspace({
  table,
  view,
  onViewChange,
}: {
  table: DataTable;
  view?: TableView;
  onViewChange: (id: string | null) => void;
}) {
  const t = useTranslations("App.Tables");
  const format = useFormatter();
  const cache = useQueryClient();
  const [mutate] = useState(createTableMutations);
  function allowNavigation(
    ignoreCurrentMutation = false,
    completedSlot?: string,
  ) {
    if (
      (pending && !ignoreCurrentMutation) ||
      (retryAction && retrySlot !== completedSlot) ||
      mutate.hasPending() ||
      (enrichmentRequest && !taskId)
    ) {
      setError(t("errors.unresolved"));
      return false;
    }
    return true;
  }
  const [definition, setDefinition] = useState<TableView["definition"]>(
    view?.definition ?? { filters: [], sort: null, visibleColumnIds: [] },
  );
  const [filterDraft, setFilterDraft] = useState(
    tableValueText(view?.definition.filters?.[0]?.value ?? null),
  );
  const [archivedRows, setArchivedRows] = useState(false);
  const [error, setError] = useState("");
  const [retryAction, setRetryAction] = useState<
    (() => Promise<unknown>) | null
  >(null);
  const [retrySlot, setRetrySlot] = useState<string>();
  const [pending, setPending] = useState(false);
  const [column, setColumn] = useState<TableColumn | "new" | null>(null);
  const [findReplace, setFindReplace] = useState(false);
  const [appendCsv, setAppendCsv] = useState(false);
  const tableMenu = useRef<HTMLButtonElement>(null);
  // The notice's Restore table, which opened the dialog without a Radix
  // trigger. Focus returns to it, or to Table options once the restore
  // removes the notice.
  const restoreOpener = useRef<HTMLButtonElement | null>(null);
  const [dialog, setDialog] = useState<
    "views" | "history" | "enrich" | "rename" | "archive" | "project" | null
  >(null);
  // The Project and version the dialog opened on: Save sends that version, so
  // a move someone else made meanwhile is refused, never silently undone.
  const [projectEdit, setProjectEdit] = useState<{
    version: number;
    from: string | null;
    to: string | null;
  } | null>(null);
  const project = useSelectedScopeProject(table.projectId);
  const chosenProject = useSelectedScopeProject(projectEdit?.to ?? null);
  // What the archive dialog was opened to do. Polling can change
  // `archivedAt` while the dialog is open; the dialog keeps its action.
  const [archiving, setArchiving] = useState(true);
  // The dialog last opened. It keeps the closing dialog's words while it
  // animates out and the table refreshes, instead of flashing "Save".
  const [shownDialog, setShownDialog] = useState(dialog);
  if (dialog !== null && dialog !== shownDialog) setShownDialog(dialog);
  const dialogKind = dialog ?? shownDialog;
  const [historyCursor, setHistoryCursor] = useState<string>();
  const [historyCell, setHistoryCell] = useState<{
    rowId?: string;
    columnId?: string;
  }>({});
  const [viewVersion, setViewVersion] = useState(view?.version);
  const [renameVersion, _setRenameVersion] = useState(table.version);
  const [viewName, setViewName] = useState(view?.name ?? "");
  const [title, setTitle] = useState(table.title);
  const [prompt, setPrompt] = useState("");
  const [agent, setAgent] = useState("");
  const [outputs, setOutputs] = useState<string[]>([]);
  const [enrichmentKey, setEnrichmentKey] = useState(() => crypto.randomUUID());
  const [enrichmentRequest, setEnrichmentRequest] =
    useState<Parameters<typeof dataTableService.enrich>[1]>();
  const [taskId, setTaskId] = useState<string | null>(null);
  // Read the pending state when a handler runs, not when the effect does.
  // `mutate.hasPending()` is not React state, so a request that goes
  // unresolved after the listeners are installed re-renders nothing, and a
  // captured boolean would let a link navigate away from a write that may
  // have committed. `allowNavigation` reads it live for the same reason.
  const isUnresolved = () =>
    pending ||
    !!retryAction ||
    mutate.hasPending() ||
    (!!enrichmentRequest && !taskId);
  const guardNavigation = isUnresolved();

  useEventListener(
    guardNavigation ? "window" : null,
    "beforeunload",
    (event) => {
      event.preventDefault();
      event.returnValue = "";
    },
  );
  useEventListener(
    guardNavigation ? "document" : null,
    "click",
    (event) => {
      const anchor =
        event.target instanceof Element
          ? event.target.closest("a[href]")
          : null;
      if (!anchor || anchor.getAttribute("target") === "_blank") return;
      if (isUnresolved()) {
        event.preventDefault();
        event.stopPropagation();
        setError(t("errors.unresolved"));
      } else if (!window.confirm(t("discardDrafts"))) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
    true,
  );
  const moveInFlight = useRef(false);

  const rowsKey = ["table-rows", table.id, definition, archivedRows];
  type Page = Awaited<ReturnType<typeof dataTableService.query>>;
  const rows = useInfiniteQuery({
    queryKey: rowsKey,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      dataTableService.query(table.id, {
        ...definition,
        cursor: pageParam,
        limit: 100,
        archived: archivedRows,
      }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    // A poll during a write would read the rows from before it, and a long
    // table would refetch every page it has loaded, so only a short one polls.
    refetchInterval: (query) =>
      moveInFlight.current ||
      pending ||
      mutate.hasPending() ||
      (query.state.data?.pages.length ?? 0) > 3
        ? false
        : 3000,
  });
  const displayedRows = rows.data?.pages.flatMap((page) => page.rows) ?? [];
  const totalRows = rows.data?.pages[0]?.total ?? displayedRows.length;

  const history = useQuery({
    queryKey: ["table-history", table.id, historyCell, historyCursor],
    queryFn: () =>
      dataTableService.history(table.id, {
        ...historyCell,
        cursor: historyCursor,
      }),
    enabled: dialog === "history",
  });
  const agents = useQuery({
    queryKey: ["table-agent-options", table.workspaceId],
    queryFn: () => dataTableService.agents(),
    enabled: dialog === "enrich",
  });
  // A Last updated column holds no stored value: nothing to filter or fill.
  const writableColumns = table.columns.filter(
    (column) => column.type !== "last_updated",
  );
  const columnLayout = useColumnLayout(table);
  const columns = (
    definition.visibleColumnIds?.length
      ? table.columns.filter((column) =>
          definition.visibleColumnIds?.includes(column.id),
        )
      : table.columns
  ).map(columnLayout.withLayout);
  async function refresh() {
    await Promise.all([
      cache.invalidateQueries({ queryKey: ["table-rows", table.id] }),
      cache.invalidateQueries({ queryKey: ["data-table", table.id] }),
      cache.invalidateQueries({ queryKey: ["table-history", table.id] }),
    ]);
  }
  async function run(action: () => Promise<unknown>, slot?: string) {
    if (retryAction && action !== retryAction && slot !== retrySlot) {
      setError(t("errors.unresolved"));
      return;
    }
    setPending(true);
    setError("");
    try {
      await action();
      setRetryAction(null);
      setRetrySlot(undefined);
      await refresh();
    } catch (error) {
      // Capture the original action and render snapshot, never rebuild from polled props.
      const unresolved = slot ? mutate.isPending(slot) : false;
      setRetryAction((previous) => (unresolved ? (previous ?? action) : null));
      setRetrySlot((previous) => (unresolved ? (previous ?? slot) : undefined));
      setError(tableError(error, t));
    } finally {
      setPending(false);
    }
  }
  /** Row heights and the frozen column count are remembered per table, in this browser. */
  const prefKey = `table-sheet:${table.id}`;
  const [prefs, setPrefs] = useState<{ rowHeight: number; frozen: number }>(
    () => {
      try {
        return {
          rowHeight: 32,
          frozen: 1,
          ...JSON.parse(localStorage.getItem(prefKey) ?? "{}"),
        };
      } catch {
        return { rowHeight: 32, frozen: 1 };
      }
    },
  );
  function savePrefs(next: Partial<typeof prefs>) {
    const merged = { ...prefs, ...next };
    setPrefs(merged);
    try {
      localStorage.setItem(prefKey, JSON.stringify(merged));
    } catch {}
  }
  const [renaming, setRenaming] = useState<string | null>(null);
  const [filterFor, setFilterFor] = useState<TableColumn | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [findText, setFindText] = useState("");
  const [findIndex, setFindIndex] = useState(0);
  const findInput = useRef<HTMLInputElement>(null);
  const online = useOnline();

  /** Writes show at once in the loaded pages; the next read confirms them. */
  function applied(
    changed: TableRow[],
    optimistic?: Map<
      string,
      { values?: TableRow["values"]; archived?: boolean }
    >,
  ) {
    if (!changed.length && !optimistic) return void refresh();
    cache.setQueryData<InfiniteData<Page, string | undefined>>(
      rowsKey,
      (previous) => {
        if (!previous) return previous;
        const byId = new Map(changed.map((row) => [row.id, row]));
        // A row just inserted shows at the end of the last loaded page, so
        // it is there with its toast; the next read puts it in order.
        const loaded = new Set(
          previous.pages.flatMap((page) => page.rows.map((row) => row.id)),
        );
        const inserted = rows.hasNextPage
          ? []
          : changed.filter(
              (row) => !loaded.has(row.id) && archivedRows === !!row.archivedAt,
            );
        return {
          ...previous,
          pages: previous.pages.map((page, index, pages) => ({
            ...page,
            rows: [
              ...page.rows,
              ...(index === pages.length - 1 ? inserted : []),
            ].flatMap((row) => {
              const saved = byId.get(row.id);
              if (saved)
                return archivedRows === !!saved.archivedAt ? [saved] : [];
              const guess = optimistic?.get(row.id);
              if (!guess) return [row];
              if (guess.archived !== undefined)
                return guess.archived === archivedRows ? [row] : [];
              return [
                {
                  ...row,
                  version: row.version + 1,
                  values: { ...row.values, ...guess.values },
                },
              ];
            }),
          })),
        };
      },
    );
  }
  const scroller = useRef<HTMLDivElement>(null);
  const sheet = useSheet({
    rows: displayedRows,
    scroller,
    geometry: () => ({
      rowHeight: prefs.rowHeight,
      widths: columns.map(columnWidth),
      frozen: Math.min(prefs.frozen, columns.length),
    }),
    columns,
    storedColumnIds: writableColumns
      .filter((column) => !tableCount(column))
      .map((column) => column.id),
    readOnly: !!table.archivedAt || archivedRows,
    canMoveRows: !definition.sort && !definition.filters?.length,
    hasMore: !!rows.hasNextPage,
    getRows: () =>
      cache
        .getQueryData<InfiniteData<Page>>(rowsKey)
        ?.pages.flatMap((page) => page.rows) ?? displayedRows,
    run,
    send: async (body, slot) =>
      (
        await mutate(slot, body, (request) =>
          dataTableService.batch(table.id, request),
        )
      ).rows,
    addColumns: async (fresh) => {
      const latest = latestTable();
      await mutate(
        "columns",
        {
          version: latest.version,
          columns: [...latest.columns, ...fresh],
        },
        (body) => dataTableService.update(table.id, body),
      );
    },
    applied,
  });
  /** The rows of the selected range, for "Ask an agent". */
  const selected = sheet.range
    ? displayedRows
        .slice(sheet.range.r0, sheet.range.r1 + 1)
        .map((row) => row.id)
    : [];

  function latestTable(): DataTable {
    return cache
      .getQueriesData<DataTable>({ queryKey: ["data-table", table.id] })
      .reduce(
        (latest, [, data]) =>
          data && data.version > latest.version ? data : latest,
        table,
      );
  }
  /** Column changes go through the table's own update, one at a time. */
  function saveColumns(
    change: (columns: DataTable["columns"]) => DataTable["columns"],
  ) {
    void run(async () => {
      const latest = latestTable();
      await mutate(
        "columns",
        { version: latest.version, columns: change(latest.columns) },
        (body) => dataTableService.update(table.id, body),
      );
    }, "columns");
  }
  function handleRename(columnId: string, name: string | null) {
    setRenaming(null);
    const next = name?.trim();
    if (!next || next === table.columns.find((c) => c.id === columnId)?.name)
      return;
    saveColumns((all) =>
      all.map((column) =>
        column.id === columnId ? { ...column, name: next } : column,
      ),
    );
  }
  function insertColumnLeft(columnId: string) {
    const id = crypto.randomUUID();
    saveColumns((all) => {
      const at = all.findIndex((column) => column.id === columnId);
      const fresh = {
        id,
        name: t("sheet.newColumn"),
        type: "text",
      } as TableColumn;
      return [...all.slice(0, at), fresh, ...all.slice(at)];
    });
    setRenaming(id);
  }
  function saveTitle(value: string) {
    const next = value.trim();
    if (!next || next === table.title) return;
    void run(async () => {
      await mutate(
        "title",
        { version: latestTable().version, title: next },
        (body) => dataTableService.update(table.id, body),
      );
    }, "title");
  }
  /** Fit: the widest loaded value, measured, within sane bounds. */
  function handleFit(columnId: string) {
    const index = columns.findIndex((column) => column.id === columnId);
    if (index < 0) return;
    const context = document.createElement("canvas").getContext("2d");
    if (!context) return;
    context.font = "14px Inter, system-ui, sans-serif";
    let widest = context.measureText(columns[index].name).width + 60;
    for (const row of displayedRows.slice(0, 500))
      widest = Math.max(
        widest,
        context.measureText(tableValueText(row.values[columnId])).width + 28,
      );
    columnLayout.setWidth(
      columnId,
      Math.round(Math.min(480, Math.max(80, widest))),
    );
  }

  // Find (Ctrl/Cmd+F): matches among the loaded rows, shown in the grid.
  const matches: { r: number; c: number }[] = [];
  const needle = findText.trim().toLowerCase();
  if (findOpen && needle)
    displayedRows.forEach((row, r) =>
      columns.forEach((column, c) => {
        if (
          tableValueText(row.values[column.id]).toLowerCase().includes(needle)
        )
          matches.push({ r, c });
      }),
    );
  const marks = new Set(matches.map((match) => `${match.r}:${match.c}`));
  function jumpToMatch(step: 1 | -1) {
    if (!matches.length) return;
    const next = (findIndex + step + matches.length) % matches.length;
    setFindIndex(next);
    sheet.select(cellSelection({ row: matches[next].r, col: matches[next].c }));
  }
  useEventListener("window", "keydown", (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") {
      event.preventDefault();
      setFindOpen(true);
      requestAnimationFrame(() => findInput.current?.select());
    }
  });

  const sort = definition.sort ?? null;
  const hiddenCount = table.columns.length - columns.length;

  const filterColumn = table.columns.find(
    (column) => column.id === definition.filters?.[0]?.columnId,
  );
  function filterDefinition(text: string): TableView["definition"] {
    const filter = definition.filters?.[0];
    if (!filter) return definition;
    const column = table.columns.find(
      (column) => column.id === filter.columnId,
    );
    if (!column) return definition;
    const value =
      filter.operator === "equals" ? parseTableInput(column, text) : text;
    return { ...definition, filters: [{ ...filter, value }] };
  }
  function handleFilterValue(text: string) {
    try {
      handleDefinition(filterDefinition(text));
      setError("");
    } catch (error) {
      setError(tableError(error, t));
    }
  }
  const filters = definition.filters ?? [];
  function filterText(filter: (typeof filters)[number]): string {
    if (filter.operator === "empty") return t("isEmpty");
    const value = Array.isArray(filter.value)
      ? filter.value.join(", ")
      : tableValueText(filter.value ?? null);
    const sign = { not_equals: "≠ ", gt: "> ", lt: "< ", starts_with: "…" }[
      filter.operator as string
    ];
    return `${sign ?? ""}${value}${filter.operator === "starts_with" ? "…" : ""}`;
  }
  function handleDefinition(next: TableView["definition"]) {
    setDefinition(next);
  }
  async function handleExport(format: "csv" | "xlsx") {
    const rows = await tableRows(table.id, columns, {
      ...definition,
      archived: archivedRows,
    });
    if (rows === null) throw new Error(t("exportLimit"));
    const file =
      format === "csv"
        ? new Blob([encodeTableCsv(rows)], { type: "text/csv;charset=utf-8" })
        : await encodeTableXlsx(table.title, columns, rows);
    const url = URL.createObjectURL(file);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${table.title}.${format}`;
    link.click();
    URL.revokeObjectURL(url);
  }
  // A sort or filter defines the order; archived rows have none to change.
  async function runMove(
    slot: string,
    preview: () => void,
    send: (slot: string) => Promise<unknown>,
  ) {
    if (moveInFlight.current || pending) return;
    if (retryAction) {
      setError(t("errors.unresolved"));
      return;
    }
    moveInFlight.current = true;
    preview();
    try {
      await run(async () => {
        try {
          await send(slot);
        } catch (error) {
          await refresh();
          throw error;
        }
      }, slot);
    } finally {
      moveInFlight.current = false;
    }
  }
  async function handleColumnMove(columnId: string, overId: string) {
    const ids = table.columns.map((column) => column.id);
    const order = moveIdToSlot(ids, columnId, overId);
    if (order === ids) return;
    const next = order.flatMap(
      (id) => table.columns.find((column) => column.id === id) ?? [],
    );
    await runMove(
      "reorder",
      () =>
        cache.setQueriesData<DataTable>(
          { queryKey: ["data-table", table.id] },
          (previous) => previous && { ...previous, columns: next },
        ),
      () =>
        mutate("reorder", { version: table.version, columns: next }, (body) =>
          dataTableService.update(table.id, body),
        ),
    );
  }
  /** Steps among the visible columns, so a hidden one never absorbs a move. */
  function handleColumnStep(columnId: string, step: -1 | 1) {
    const index = columns.findIndex((column) => column.id === columnId);
    const neighbour = columns[index + step];
    if (neighbour) void handleColumnMove(columnId, neighbour.id);
  }

  const frozen = Math.min(prefs.frozen, columns.length);
  function viewSelect(id: string | null) {
    if (!allowNavigation()) return;
    onViewChange(id);
  }
  const saving = pending || mutate.hasPending();
  function openHistory() {
    setHistoryCursor(undefined);
    setHistoryCell({});
    setDialog("history");
  }
  function copyLink() {
    void navigator.clipboard?.writeText(window.location.href);
    toast(t("sheet.linkCopied"));
  }
  const chip =
    "bg-accent inline-flex h-6 items-center gap-1.5 rounded-full ps-2.5 pe-1 text-xs whitespace-nowrap";
  const chipX =
    "text-tertiary hover:text-foreground hover:bg-quinary hit-area grid size-4 place-items-center rounded-full";
  return (
    <div className="-m-4 flex h-[calc(100dvh-4rem-var(--app-strip-height,0px))] min-w-0 flex-col">
      <div className="flex h-12 shrink-0 items-center gap-1.5 px-3.5">
        <h1 className="sr-only">{table.title}</h1>
        <Link
          href="/tables"
          aria-label={t("backToFiles")}
          className="text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-ring grid size-7 shrink-0 place-items-center rounded-md outline-hidden focus-visible:ring-2"
        >
          <ChevronLeft aria-hidden className="size-4" />
        </Link>
        <input
          key={table.title}
          defaultValue={table.title}
          aria-label={t("title")}
          readOnly={!!table.archivedAt}
          onBlur={(event) => saveTitle(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) {
              return;
            }
            if (event.key === "Enter") event.currentTarget.blur();
            if (event.key === "Escape") {
              event.currentTarget.value = table.title;
              event.currentTarget.blur();
            }
          }}
          className="hover:bg-accent focus:bg-accent focus-visible:ring-ring max-w-[40vw] min-w-16 rounded-md bg-transparent px-1.5 py-1 text-base font-semibold tracking-tight outline-hidden focus-visible:ring-2"
          style={{ width: `${Math.max(8, table.title.length + 2)}ch` }}
        />
        <div className="-my-1.5 hidden min-w-0 items-center gap-1.5 overflow-x-clip py-1.5 md:flex">
          {project && (
            <Link
              href={`/projects/${project.id}`}
              className={cn(chip, "hover:bg-quinary max-w-56 pe-2.5")}
            >
              <FolderKanban aria-hidden className="size-3 shrink-0" />
              <span className="truncate">{project.name}</span>
            </Link>
          )}
          {view && (
            <button
              type="button"
              onClick={() => viewSelect(null)}
              className={cn(chip, "hit-area pe-1.5")}
              aria-label={t("sheet.leaveView", { name: view.name })}
            >
              {view.name}
              <X aria-hidden className="text-tertiary size-3" />
            </button>
          )}
          {sort && (
            <span className={chip}>
              {t("sheet.sortedBy", {
                column:
                  table.columns.find((c) => c.id === sort.columnId)?.name ??
                  t("unknown"),
                direction: sort.direction,
              })}
              <button
                type="button"
                aria-label={t("sheet.removeSort")}
                onClick={() => handleDefinition({ ...definition, sort: null })}
                className={cn(chipX, "hit-area")}
              >
                <X aria-hidden className="size-3" />
              </button>
            </span>
          )}
          {filters.map((filter) => {
            const name =
              table.columns.find((c) => c.id === filter.columnId)?.name ??
              t("unknown");
            return (
              <span key={filter.columnId} className={cn(chip, "max-w-56")}>
                <span className="truncate">
                  {name}: {filterText(filter)}
                </span>
                <button
                  type="button"
                  aria-label={t("removeFilter", { column: name })}
                  onClick={() => {
                    setFilterDraft("");
                    handleDefinition({
                      ...definition,
                      filters: filters.filter((item) => item !== filter),
                    });
                  }}
                  className={cn(chipX, "hit-area")}
                >
                  <X aria-hidden className="size-3" />
                </button>
              </span>
            );
          })}
          {hiddenCount > 0 && (
            <span className={chip}>
              {t("sheet.hidden", { count: hiddenCount })}
              <button
                type="button"
                aria-label={t("sheet.showAll")}
                onClick={() =>
                  handleDefinition({ ...definition, visibleColumnIds: [] })
                }
                className={cn(chipX, "hit-area")}
              >
                <X aria-hidden className="size-3" />
              </button>
            </span>
          )}
          {archivedRows && (
            <Badge variant="secondary">{t("archivedRowsBadge")}</Badge>
          )}
        </div>
        <div className="flex-1" />
        {findOpen ? (
          <div className="bg-accent focus-within:ring-ring flex h-7 items-center gap-1.5 rounded-md ps-2 pe-1 focus-within:ring-2">
            <Search aria-hidden className="text-muted-foreground size-3.5" />
            <input
              ref={findInput}
              // biome-ignore lint/a11y/noAutofocus: find opens to type
              autoFocus
              value={findText}
              onChange={(event) => {
                setFindText(event.target.value);
                setFindIndex(0);
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) {
                  return;
                }
                if (event.key === "Enter") {
                  event.preventDefault();
                  jumpToMatch(event.shiftKey ? -1 : 1);
                } else if (event.key === "Escape") {
                  setFindOpen(false);
                  setFindText("");
                }
              }}
              placeholder={t("sheet.find")}
              aria-label={t("sheet.find")}
              className="w-28 bg-transparent text-sm outline-hidden md:w-44"
            />
            <span className="text-muted-foreground text-xs tabular-nums">
              {needle
                ? t("sheet.matches", {
                    index: matches.length ? findIndex + 1 : 0,
                    count: matches.length,
                  })
                : ""}
            </span>
            <button
              type="button"
              aria-label={t("sheet.closeFind")}
              onClick={() => {
                setFindOpen(false);
                setFindText("");
              }}
              className="text-muted-foreground hover:text-foreground hit-area grid size-5 place-items-center"
            >
              <X aria-hidden className="size-3.5" />
            </button>
          </div>
        ) : (
          <Button
            size="icon"
            variant="ghost"
            className="hidden md:inline-flex md:size-8"
            aria-label={t("sheet.find")}
            onClick={() => setFindOpen(true)}
          >
            <Search aria-hidden className="size-4" />
          </Button>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              size="icon"
              variant="ghost"
              className="hidden md:inline-flex md:size-8"
              aria-label={t("sheet.rowHeight")}
            >
              <AlignJustify aria-hidden className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuRadioGroup
              value={String(prefs.rowHeight)}
              onValueChange={(value) => savePrefs({ rowHeight: Number(value) })}
            >
              <DropdownMenuRadioItem value="24">
                {t("sheet.compact")}
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="32">
                {t("sheet.comfortable")}
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="48">
                {t("sheet.tall")}
              </DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <Button
          size="icon"
          variant="ghost"
          className="hidden md:inline-flex md:size-8"
          aria-label={t("history")}
          onClick={openHistory}
        >
          <History aria-hidden className="size-4" />
        </Button>
        <Button
          size="sm"
          className="hidden h-7 md:inline-flex"
          onClick={copyLink}
        >
          {t("sheet.share")}
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              size="icon"
              variant="ghost"
              ref={tableMenu}
              className="size-10 md:size-8"
              aria-label={t("tableMenu")}
            >
              <MoreHorizontal aria-hidden className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-52">
            <DropdownMenuItem className="md:hidden" onClick={openHistory}>
              {t("history")}
            </DropdownMenuItem>
            <DropdownMenuItem className="md:hidden" onClick={copyLink}>
              {t("sheet.share")}
            </DropdownMenuItem>
            {table.views.length > 0 && (
              <>
                <DropdownMenuLabel className="text-muted-foreground text-xs font-normal">
                  {t("view")}
                </DropdownMenuLabel>
                <DropdownMenuRadioGroup
                  value={view?.id ?? ""}
                  onValueChange={(value) => viewSelect(value || null)}
                >
                  <DropdownMenuRadioItem value="">
                    {t("allRows")}
                  </DropdownMenuRadioItem>
                  {table.views.map((item) => (
                    <DropdownMenuRadioItem key={item.id} value={item.id}>
                      {item.name}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </>
            )}
            <DropdownMenuItem onClick={() => setDialog("views")}>
              {t("configureView")}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            {!table.archivedAt && (
              <DropdownMenuItem
                onClick={() => {
                  setProjectEdit({
                    version: table.version,
                    from: table.projectId,
                    to: table.projectId,
                  });
                  setDialog("project");
                }}
              >
                {t("project.menu")}
              </DropdownMenuItem>
            )}
            {!table.archivedAt && (
              <DropdownMenuItem onClick={() => setFindReplace(true)}>
                {t("findReplace.title")}
              </DropdownMenuItem>
            )}
            {!table.archivedAt && (
              <DropdownMenuItem onClick={() => setAppendCsv(true)}>
                {t("appendCsv.title")}
              </DropdownMenuItem>
            )}
            {!table.archivedAt && selected.length > 0 && (
              <DropdownMenuItem
                onClick={() => {
                  setEnrichmentKey(crypto.randomUUID());
                  setEnrichmentRequest(undefined);
                  setTaskId(null);
                  setDialog("enrich");
                }}
              >
                <Bot aria-hidden />
                {t("askAgent")}
              </DropdownMenuItem>
            )}
            <DropdownMenuItem
              onClick={() => void run(() => handleExport("csv"))}
            >
              {t("exportCsv")}
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => void run(() => handleExport("xlsx"))}
            >
              {t("exportXlsx")}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuCheckboxItem
              checked={archivedRows}
              onCheckedChange={() => setArchivedRows(!archivedRows)}
            >
              {t("showArchivedRows")}
            </DropdownMenuCheckboxItem>
            <DropdownMenuItem
              onClick={() => {
                setArchiving(!table.archivedAt);
                setDialog("archive");
              }}
            >
              {table.archivedAt ? t("restore") : t("archive")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {table.archivedAt && (
        <div className="bg-muted mx-3.5 mb-2 flex flex-wrap items-center justify-between gap-3 rounded-md p-3">
          <p role="status" className="text-sm">
            {t("archivedNotice")}
          </p>
          <Button
            type="button"
            size="sm"
            className="min-h-11 gap-1.5 md:min-h-8"
            onClick={(event) => {
              restoreOpener.current = event.currentTarget;
              setArchiving(false);
              setDialog("archive");
            }}
          >
            <RotateCcw className="size-4" aria-hidden />
            {t("restore")}
          </Button>
        </div>
      )}
      {error && (
        <Alert variant="destructive" className="mx-3.5 mb-2 w-auto">
          <AlertDescription className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 break-words">{error}</span>
            {retryAction && (
              <Button
                size="sm"
                variant="outline"
                disabled={pending}
                onClick={() => void run(retryAction, retrySlot)}
              >
                {t("retry")}
              </Button>
            )}
          </AlertDescription>
        </Alert>
      )}
      {rows.error && (
        <Alert variant="destructive" className="mx-3.5 mb-2 w-auto">
          <AlertDescription className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 break-words">
              {tableError(rows.error, t)}
            </span>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void rows.refetch()}
            >
              {t("retry")}
            </Button>
          </AlertDescription>
        </Alert>
      )}
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div className="border-border relative flex min-h-0 flex-1 flex-col border-t">
            <SheetGrid
              key={prefs.rowHeight}
              scroller={scroller}
              columns={columns}
              rows={displayedRows}
              sheet={sheet}
              rowHeight={prefs.rowHeight}
              frozen={frozen}
              sort={sort}
              readOnly={!!table.archivedAt || archivedRows}
              hasMore={!!rows.hasNextPage}
              loading={rows.isPending || rows.isFetchingNextPage}
              title={table.title}
              marks={marks}
              activeMark={matches[findIndex]}
              onMore={() => void rows.fetchNextPage()}
              onAddRow={() => sheet.actions.insertRow("end")}
              onAddColumn={() => setColumn("new")}
              renaming={renaming}
              onRename={handleRename}
              onResize={columnLayout.setWidth}
              onResizePreview={columnLayout.preview}
              onFit={handleFit}
              renderColumnMenu={(col, i) => (
                <>
                  <DropdownMenuItem
                    onSelect={() =>
                      handleDefinition({
                        ...definition,
                        sort: { columnId: col.id, direction: "asc" },
                      })
                    }
                  >
                    {t("sortAscending")}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() =>
                      handleDefinition({
                        ...definition,
                        sort: { columnId: col.id, direction: "desc" },
                      })
                    }
                  >
                    {t("sortDescending")}
                  </DropdownMenuItem>
                  {col.type !== "last_updated" && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem onSelect={() => setFilterFor(col)}>
                        {t("sheet.filterEllipsis")}
                      </DropdownMenuItem>
                    </>
                  )}
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onSelect={() =>
                      savePrefs({ frozen: frozen > i ? i : i + 1 })
                    }
                  >
                    {frozen > i ? t("sheet.unfreeze") : t("sheet.freeze")}
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => handleFit(col.id)}>
                    {t("fitColumn")}
                  </DropdownMenuItem>
                  {!table.archivedAt && (
                    <>
                      <DropdownMenuItem onSelect={() => setRenaming(col.id)}>
                        {t("sheet.renameColumn")}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onSelect={() =>
                          setColumn(
                            table.columns.find((c) => c.id === col.id) ?? "new",
                          )
                        }
                      >
                        {t("editColumn")}
                      </DropdownMenuItem>
                      <DropdownMenuCheckboxItem
                        checked={col.wrap === true}
                        onCheckedChange={(checked) =>
                          columnLayout.setWrap(col.id, checked)
                        }
                      >
                        {t("wrapText")}
                      </DropdownMenuCheckboxItem>
                    </>
                  )}
                  <DropdownMenuItem
                    disabled={columns.length < 2}
                    onSelect={() =>
                      handleDefinition({
                        ...definition,
                        visibleColumnIds: columns
                          .filter((c) => c.id !== col.id)
                          .map((c) => c.id),
                      })
                    }
                  >
                    {t("sheet.hide")}
                  </DropdownMenuItem>
                  {!table.archivedAt && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        onSelect={() => insertColumnLeft(col.id)}
                      >
                        {t("sheet.insertLeft")}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onSelect={() => handleColumnStep(col.id, -1)}
                      >
                        {t("moveLeft")}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onSelect={() => handleColumnStep(col.id, 1)}
                      >
                        {t("moveRight")}
                      </DropdownMenuItem>
                    </>
                  )}
                </>
              )}
            />
            {!rows.isPending && displayedRows.length === 0 && (
              <div className="absolute inset-x-0 top-8 z-30 flex flex-col items-center gap-4 px-6 pt-16 text-center">
                <p className="text-muted-foreground max-w-sm text-sm">
                  {filters.length > 0
                    ? t("sheet.noMatch")
                    : archivedRows
                      ? t("noRowsArchived")
                      : t("sheet.emptyTitle")}
                </p>
                {!table.archivedAt && !archivedRows && (
                  <div className="flex flex-wrap justify-center gap-2">
                    {filters.length > 0 ? (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          handleDefinition({ ...definition, filters: [] })
                        }
                      >
                        {t("clearFilters")}
                      </Button>
                    ) : (
                      <>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setColumn("new")}
                        >
                          {t("sheet.emptyAddColumn")}
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={sheet.actions.paste}
                        >
                          {t("sheet.emptyPaste")}
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setAppendCsv(true)}
                        >
                          {t("sheet.emptyImport")}
                        </Button>
                      </>
                    )}
                  </div>
                )}
              </div>
            )}
            {rows.isPending && (
              <div aria-hidden className="bg-background absolute inset-0 z-40">
                {Array.from({ length: 14 }, (_, i) => (
                  <div
                    key={i}
                    className="border-border flex items-center border-b ps-14"
                    style={{ height: i ? prefs.rowHeight : 32 }}
                  >
                    <Skeleton className="h-3 w-40" />
                  </div>
                ))}
              </div>
            )}
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem onSelect={sheet.actions.cut}>
            {t("sheet.cut")}
            <ContextMenuShortcut>⌘X</ContextMenuShortcut>
          </ContextMenuItem>
          <ContextMenuItem onSelect={sheet.actions.copy}>
            {t("sheet.copy")}
            <ContextMenuShortcut>⌘C</ContextMenuShortcut>
          </ContextMenuItem>
          <ContextMenuItem onSelect={sheet.actions.paste}>
            {t("sheet.paste")}
            <ContextMenuShortcut>⌘V</ContextMenuShortcut>
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem onSelect={sheet.actions.fillDown}>
            {t("sheet.fillDown")}
            <ContextMenuShortcut>⌘D</ContextMenuShortcut>
          </ContextMenuItem>
          <ContextMenuItem onSelect={sheet.actions.fillRight}>
            {t("sheet.fillRight")}
            <ContextMenuShortcut>⌘R</ContextMenuShortcut>
          </ContextMenuItem>
          <ContextMenuItem onSelect={sheet.actions.clear}>
            {t("sheet.clear")}
            <ContextMenuShortcut>⌫</ContextMenuShortcut>
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem onSelect={() => sheet.actions.insertRow("above")}>
            {t("sheet.insertAbove")}
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => sheet.actions.insertRow("below")}>
            {t("sheet.insertBelow")}
          </ContextMenuItem>
          <ContextMenuItem
            disabled={!!table.archivedAt || archivedRows}
            onSelect={sheet.actions.duplicateRow}
          >
            {t("sheet.duplicateRow")}
            <ContextMenuShortcut>⌥⇧D</ContextMenuShortcut>
          </ContextMenuItem>
          <ContextMenuItem
            disabled={!!sort || filters.length > 0}
            onSelect={() => sheet.actions.moveRows("up")}
          >
            {t("sheet.moveUp")}
            <ContextMenuShortcut>⌥↑</ContextMenuShortcut>
          </ContextMenuItem>
          <ContextMenuItem
            disabled={!!sort || filters.length > 0}
            onSelect={() => sheet.actions.moveRows("down")}
          >
            {t("sheet.moveDown")}
            <ContextMenuShortcut>⌥↓</ContextMenuShortcut>
          </ContextMenuItem>
          <ContextMenuItem onSelect={sheet.actions.deleteRows}>
            {t("sheet.deleteRows")}
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem
            disabled={!sheet.canUndo}
            onSelect={sheet.actions.undo}
          >
            {t("sheet.undo")}
            <ContextMenuShortcut>⌘Z</ContextMenuShortcut>
          </ContextMenuItem>
          <ContextMenuItem
            disabled={!sheet.canRedo}
            onSelect={sheet.actions.redo}
          >
            {t("sheet.redo")}
            <ContextMenuShortcut>⇧⌘Z</ContextMenuShortcut>
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      <SheetStatus
        selected={
          sheet.range
            ? {
                rows: sheet.range.r1 - sheet.range.r0 + 1,
                cols: sheet.range.c1 - sheet.range.c0 + 1,
              }
            : null
        }
        stats={sheet.stats}
        shown={displayedRows.length}
        total={totalRows}
        saving={saving}
        online={online}
      />
      {filterFor && (
        <SheetFilterDialog
          column={filterFor}
          current={filters.find((f) => f.columnId === filterFor.id)}
          onClose={() => setFilterFor(null)}
          onApply={(filter) => {
            // A greater-than and a less-than on one column make a range; any
            // other filter replaces the column's own.
            const range = (op: string) => op === "gt" || op === "lt";
            const others = filters.filter(
              (f) =>
                f.columnId !== filterFor.id ||
                (filter &&
                  range(f.operator) &&
                  range(filter.operator) &&
                  f.operator !== filter.operator),
            );
            setFilterFor(null);
            setFilterDraft("");
            handleDefinition({
              ...definition,
              filters: filter ? [...others, filter] : others,
            });
          }}
        />
      )}
      {column && (
        <TableColumnDialog
          table={table}
          column={column === "new" ? undefined : column}
          onClose={() => setColumn(null)}
          onSaved={() => void refresh()}
        />
      )}
      {appendCsv && (
        <TableAppendCsv
          table={table}
          returnFocus={tableMenu}
          onChanged={() => void refresh()}
          onClose={() => setAppendCsv(false)}
          onDone={(count) => toast.success(t("appendCsv.done", { count }))}
        />
      )}
      {findReplace && (
        <TableFindReplace
          table={table}
          returnFocus={tableMenu}
          onClose={() => setFindReplace(false)}
          onDone={(count) => {
            void refresh();
            toast.success(t("findReplace.done", { count }), {
              action: {
                label: t("history"),
                onClick: () => {
                  setHistoryCursor(undefined);
                  setHistoryCell({});
                  setDialog("history");
                },
              },
            });
          }}
        />
      )}
      <Dialog
        open={dialog !== null}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
      >
        <DialogContent
          className="app-scrollbar max-h-[85dvh] overflow-y-auto sm:max-w-xl"
          onCloseAutoFocus={(event) => {
            const opener = restoreOpener.current;
            if (!opener) return;
            restoreOpener.current = null;
            event.preventDefault();
            (opener.isConnected ? opener : tableMenu.current)?.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              {dialogKind === "views"
                ? t("configureView")
                : dialogKind === "history"
                  ? t("history")
                  : dialogKind === "enrich"
                    ? t("askAgent")
                    : dialogKind === "rename"
                      ? t("rename")
                      : dialogKind === "project"
                        ? t("project.title")
                        : archiving
                          ? t("archive")
                          : t("restore")}
            </DialogTitle>
            <DialogDescription>
              {dialogKind === "enrich"
                ? t("enrichDescription")
                : dialogKind === "history"
                  ? t("historyDescription")
                  : dialogKind === "archive"
                    ? t(archiving ? "archiveDescription" : "restoreDescription")
                    : dialogKind === "project"
                      ? t("project.description")
                      : t("tableSettings")}
            </DialogDescription>
          </DialogHeader>
          {dialog === "project" && projectEdit && (
            <div className="grid gap-3">
              <ProjectScopeMenu
                selectedProjectId={projectEdit.to}
                onSelect={(id) => setProjectEdit({ ...projectEdit, to: id })}
                excludeCmo
                className="max-h-80 rounded-md border"
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p role="status" className="min-w-0 text-sm">
                  {projectEdit.to
                    ? t("project.chosen", {
                        name: chosenProject?.name ?? "…",
                      })
                    : t("project.none")}
                </p>
                {projectEdit.to && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="min-h-11 md:min-h-8"
                    onClick={() => setProjectEdit({ ...projectEdit, to: null })}
                  >
                    {t("project.clear")}
                  </Button>
                )}
              </div>
              {/* The header's Project chip shows from md; below it, this is the way there. */}
              {project && (
                <Link
                  href={`/projects/${project.id}`}
                  className="text-muted-foreground hover:text-foreground inline-flex min-h-11 w-fit items-center text-sm underline underline-offset-4 md:hidden"
                >
                  {t("project.open", { name: project.name })}
                </Link>
              )}
            </div>
          )}
          {dialog === "rename" && (
            <div className="grid gap-2">
              <Label htmlFor="rename-table">{t("title")}</Label>
              <Input
                id="rename-table"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
              />
            </div>
          )}
          {dialog === "views" && (
            <div className="grid gap-4">
              <div className="grid gap-2">
                <Label htmlFor="view-name">{t("viewName")}</Label>
                <Input
                  id="view-name"
                  value={viewName}
                  onChange={(event) => setViewName(event.target.value)}
                />
              </div>
              <fieldset className="grid gap-2">
                <legend className="mb-2 text-sm font-medium">
                  {t("visibleColumns")}
                </legend>
                {table.columns.map((column) => (
                  <label
                    key={column.id}
                    className="flex items-center gap-2 text-sm"
                  >
                    <Checkbox
                      checked={columns.some((item) => item.id === column.id)}
                      disabled={
                        columns.length === 1 && columns[0].id === column.id
                      }
                      onCheckedChange={(checked) =>
                        handleDefinition({
                          ...definition,
                          visibleColumnIds: checked
                            ? [...columns.map((item) => item.id), column.id]
                            : columns
                                .filter((item) => item.id !== column.id)
                                .map((item) => item.id),
                        })
                      }
                    />
                    {column.name}
                  </label>
                ))}
              </fieldset>
              <div className="grid gap-2">
                <Label htmlFor="filter-column">{t("filter")}</Label>
                <select
                  id="filter-column"
                  className={withEditableTextSize(
                    "bg-background h-10 rounded-md border px-3",
                  )}
                  value={definition.filters?.[0]?.columnId ?? ""}
                  onChange={(event) => {
                    setFilterDraft("");
                    handleDefinition({
                      ...definition,
                      filters: event.target.value
                        ? [
                            {
                              columnId: event.target.value,
                              operator: "contains",
                              value: "",
                            },
                          ]
                        : [],
                    });
                  }}
                >
                  <option value="">{t("noFilter")}</option>
                  {writableColumns.map((column) => (
                    <option value={column.id} key={column.id}>
                      {column.name}
                    </option>
                  ))}
                </select>
                {definition.filters?.[0] && (
                  <>
                    <select
                      aria-label={t("operator")}
                      className={withEditableTextSize(
                        "bg-background h-10 rounded-md border px-3",
                      )}
                      value={definition.filters[0].operator}
                      onChange={(event) =>
                        handleDefinition({
                          ...definition,
                          filters: [
                            {
                              ...definition.filters![0],
                              operator: event.target.value as
                                | "contains"
                                | "equals"
                                | "empty",
                            },
                          ],
                        })
                      }
                    >
                      <option value="contains">{t("contains")}</option>
                      <option value="equals">{t("equals")}</option>
                      <option value="empty">{t("isEmpty")}</option>
                    </select>
                    {filterColumn?.type === "single_select" ||
                    filterColumn?.type === "multiple_select" ? (
                      // Options are a closed set, so pick one rather than type
                      // text that may match nothing.
                      <select
                        aria-label={t("filterValue")}
                        className={withEditableTextSize(
                          "bg-background h-10 rounded-md border px-3",
                        )}
                        value={filterDraft}
                        onChange={(event) => {
                          setFilterDraft(event.target.value);
                          handleFilterValue(event.target.value);
                        }}
                      >
                        <option value="">{t("anyOption")}</option>
                        {filterColumn.options?.map((option) => (
                          <option key={option} value={option}>
                            {option}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <Input
                        aria-label={t("filterValue")}
                        value={filterDraft}
                        onChange={(event) => setFilterDraft(event.target.value)}
                        onBlur={() => handleFilterValue(filterDraft)}
                        onKeyDown={(event) => {
                          if (
                            event.nativeEvent.isComposing ||
                            event.keyCode === 229
                          ) {
                            return;
                          }
                          if (event.key === "Enter")
                            handleFilterValue(filterDraft);
                        }}
                      />
                    )}
                  </>
                )}
              </div>
              <div className="grid gap-2">
                <span className="text-sm font-medium">{t("sort")}</span>
                <div className="flex items-center justify-between gap-3">
                  <p className="text-muted-foreground min-w-0 text-sm">
                    {definition.sort
                      ? t("sortedBy", {
                          column:
                            table.columns.find(
                              (column) =>
                                column.id === definition.sort?.columnId,
                            )?.name ?? t("unknown"),
                          direction:
                            definition.sort.direction === "asc"
                              ? t("ascending")
                              : t("descending"),
                        })
                      : t("noSort")}
                  </p>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!definition.sort}
                    onClick={() =>
                      handleDefinition({ ...definition, sort: null })
                    }
                  >
                    {t("clearSort")}
                  </Button>
                </div>
              </div>
            </div>
          )}
          {dialog === "history" && (
            <div className="space-y-4">
              {history.isPending && <p role="status">{t("loading")}</p>}
              {history.error && (
                <p role="alert">{tableError(history.error, t)}</p>
              )}
              {history.data?.items.length === 0 && <p>{t("noHistory")}</p>}
              {history.data?.items.map((change) => (
                <article
                  key={change.id}
                  className="rounded-md border p-3 text-sm"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground min-w-0 truncate">
                      {change.actorName ?? change.actorKind} ·{" "}
                      {format.dateTime(
                        new Date(change.createdAt),
                        "dateTimeShort",
                      )}
                    </span>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={pending || !change.rowId}
                      onClick={() =>
                        void run(
                          () =>
                            mutate(
                              `undo:${change.batchId}`,
                              { batchId: change.batchId },
                              (body) =>
                                dataTableService.undo(
                                  table.id,
                                  body.batchId,
                                  body.key,
                                ),
                            ),
                          `undo:${change.batchId}`,
                        )
                      }
                    >
                      {t("undoBatch")}
                    </Button>
                  </div>
                  <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
                    <dt className="text-muted-foreground">{t("before")}</dt>
                    <dd className="min-w-0 break-words text-sm">
                      {tableHistoryText(change.before, {
                        archived: t("archived"),
                        active: t("active"),
                        row: t("row"),
                        unknown: t("unknown"),
                        yes: t("yes"),
                        no: t("no"),
                        position: t("previousPosition"),
                      })}
                    </dd>
                    <dt className="text-muted-foreground">{t("after")}</dt>
                    <dd className="min-w-0 break-words text-sm">
                      {tableHistoryText(change.after, {
                        archived: t("archived"),
                        active: t("active"),
                        row: t("row"),
                        unknown: t("unknown"),
                        yes: t("yes"),
                        no: t("no"),
                        position: t("newPosition"),
                      })}
                    </dd>
                  </dl>
                  {Array.isArray(change.evidence) &&
                    change.evidence.map((source, index) =>
                      source &&
                      typeof source === "object" &&
                      "url" in source &&
                      typeof source.url === "string" &&
                      /^https?:\/\//.test(source.url) ? (
                        <a
                          key={index}
                          href={source.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="mt-2 block break-all underline"
                        >
                          {source.url}
                        </a>
                      ) : null,
                    )}
                  {change.taskId && (
                    <Link
                      className="mt-2 block underline"
                      href={`/tasks/${change.taskId}`}
                    >
                      {t("openTask")}
                    </Link>
                  )}
                </article>
              ))}
              <div className="flex gap-2">
                {historyCursor && (
                  <Button
                    variant="outline"
                    onClick={() => setHistoryCursor(undefined)}
                  >
                    {t("firstPage")}
                  </Button>
                )}
                {history.data?.nextCursor && (
                  <Button
                    variant="outline"
                    onClick={() =>
                      setHistoryCursor(history.data?.nextCursor ?? undefined)
                    }
                  >
                    {t("nextPage")}
                  </Button>
                )}
              </div>
            </div>
          )}
          {dialog === "enrich" && (
            <div className="grid gap-4">
              <div className="grid gap-2">
                <Label htmlFor="table-prompt">{t("instruction")}</Label>
                <Textarea
                  id="table-prompt"
                  disabled={pending || !!enrichmentRequest}
                  value={prompt}
                  placeholder={t("promptExample")}
                  onChange={(event) => setPrompt(event.target.value)}
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="table-agent">{t("agent")}</Label>
                <select
                  id="table-agent"
                  disabled={pending || !!enrichmentRequest}
                  className={withEditableTextSize(
                    "bg-background h-10 rounded-md border px-3",
                  )}
                  value={agent}
                  onChange={(event) => setAgent(event.target.value)}
                >
                  <option value="">{t("chooseAgent")}</option>
                  {agents.data?.bot && (
                    <option value={`bot:${agents.data.bot.id}`}>
                      {agents.data.bot.name}
                    </option>
                  )}
                  {agents.data?.coworkers.map((coworker) => (
                    <option key={coworker.id} value={`coworker:${coworker.id}`}>
                      {coworker.name}
                    </option>
                  ))}
                </select>
              </div>
              <fieldset className="grid gap-2">
                <legend className="mb-2 text-sm font-medium">
                  {t("outputColumns")}
                </legend>
                {writableColumns.map((column) => (
                  <label
                    key={column.id}
                    className="flex items-center gap-2 text-sm"
                  >
                    <Checkbox
                      checked={outputs.includes(column.id)}
                      disabled={pending || !!enrichmentRequest}
                      onCheckedChange={(checked) =>
                        setOutputs(
                          checked
                            ? [...outputs, column.id]
                            : outputs.filter((id) => id !== column.id),
                        )
                      }
                    />
                    {column.name}
                  </label>
                ))}
              </fieldset>
              {taskId && (
                <Link className="underline" href={`/tasks/${taskId}`}>
                  {t("openTask")}
                </Link>
              )}
            </div>
          )}
          {error && (
            <Alert variant="destructive">
              <AlertDescription className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 break-words">{error}</span>
                {retryAction && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={pending}
                    onClick={() => void run(retryAction, retrySlot)}
                  >
                    {t("retry")}
                  </Button>
                )}
              </AlertDescription>
            </Alert>
          )}
          {dialog !== "history" && (
            <DialogFooter>
              <Button
                disabled={
                  (dialog === "enrich" && !!taskId) ||
                  // An unresolved archive or restore is only ever retried as
                  // sent; polling must not turn it into the opposite action.
                  (dialog === "archive" && retrySlot === "archive")
                }
                loading={pending}
                onClick={() =>
                  void run(
                    async () => {
                      if (dialog === "views") {
                        const saved = await mutate(
                          "save-view",
                          {
                            id: view?.id,
                            version: viewVersion,
                            name: viewName,
                            definition: filterDefinition(filterDraft),
                          },
                          (body) => dataTableService.view(table.id, body),
                        );
                        setViewVersion(saved.version);
                        // Selecting the view remounts this workspace keyed on
                        // the view ID, and the remount seeds its definition
                        // from the table query. Refresh that query first, or a
                        // just-saved view reopens with the default definition
                        // and silently drops its filters and hidden columns.
                        await refresh();
                        if (allowNavigation(true, "save-view"))
                          onViewChange(saved.id);
                      } else if (dialog === "rename")
                        await mutate(
                          "rename",
                          { version: renameVersion, title },
                          (body) => dataTableService.update(table.id, body),
                        );
                      else if (
                        dialog === "project" &&
                        projectEdit &&
                        projectEdit.to !== projectEdit.from
                      )
                        await mutate(
                          "project",
                          {
                            version: projectEdit.version,
                            projectId: projectEdit.to,
                          },
                          (body) => dataTableService.update(table.id, body),
                        );
                      else if (dialog === "archive") {
                        await mutate(
                          "archive",
                          {
                            version: table.version,
                            archived: archiving,
                          },
                          (body) => dataTableService.update(table.id, body),
                        );
                        // Saved: the notice goes once the table refreshes,
                        // however long that takes, so focus Table options.
                        if (restoreOpener.current)
                          restoreOpener.current = tableMenu.current;
                      } else if (dialog === "enrich") {
                        const [kind, id] = agent.split(":");
                        const request = enrichmentRequest ?? {
                          key: enrichmentKey,
                          prompt,
                          rowIds: selected,
                          columnIds: outputs,
                          ...(kind === "bot"
                            ? { assigneeSokoBotId: id }
                            : { assigneeId: id }),
                        };
                        if (
                          !request.prompt.trim() ||
                          request.prompt.trim().length > 4000 ||
                          !request.columnIds.length ||
                          !request.rowIds.length ||
                          !(request.assigneeId || request.assigneeSokoBotId)
                        )
                          throw new Error(t("enrichmentRequired"));
                        setEnrichmentRequest(request);
                        const result = await mutate(
                          enrichmentKey,
                          request,
                          (body) => dataTableService.enrich(table.id, body),
                        ).catch((error: unknown) => {
                          if (isTableRejection(error)) {
                            setEnrichmentRequest(undefined);
                            setEnrichmentKey(crypto.randomUUID());
                          }
                          throw error;
                        });
                        setTaskId(result.taskId);
                        return;
                      }
                      setDialog(null);
                    },
                    dialog === "views"
                      ? "save-view"
                      : dialog === "rename"
                        ? "rename"
                        : dialog === "project"
                          ? "project"
                          : dialog === "archive"
                            ? "archive"
                            : dialog === "enrich"
                              ? enrichmentKey
                              : undefined,
                  )
                }
              >
                {dialogKind === "enrich"
                  ? t("createTask")
                  : dialogKind === "archive"
                    ? t(archiving ? "archive" : "restore")
                    : t("save")}
              </Button>
            </DialogFooter>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
