"use client";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { FolderKanban, MoreHorizontal, Search, Table2, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { useQueryState } from "nuqs";
import { useState } from "react";
import { toast } from "sonner";
import { useDebounce } from "use-debounce";
import { useSelectedScopeProject } from "@/app/components/project-scope/use-scope-projects";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { getEnvPublicConfig } from "@/config/env.public";
import { useSession } from "@/lib/auth/auth.client";
import { dataTableService } from "@/lib/services/data-table.client";
import { cn } from "@/lib/utils";
import { finishTableCopy } from "./table-copy";
import { TableCreateDialog } from "./table-create-dialog";
import { planPastedTable } from "./table-paste-create";
import { tableError } from "./table-value";

const ROW =
  "grid grid-cols-[minmax(0,1fr)_7rem_9rem] items-center gap-4 px-3.5 md:grid-cols-[minmax(0,1fr)_8rem_10rem]";

/**
 * The Tables tab: every table of the workspace as one quiet list, full-bleed
 * under a single toolbar, like the sheet it opens.
 */
export function TablesPage() {
  const t = useTranslations("App.Tables");
  const format = useFormatter();
  const router = useRouter();
  const { data: session } = useSession();
  const workspaceId = session?.session.activeOrganizationId ?? null;
  const [value, setValue] = useState("");
  const [archived, setArchived] = useState(false);
  // A Project's Overview links here with its id: only that Project's tables.
  const [projectId, setProjectId] = useQueryState("projectId");
  const project = useSelectedScopeProject(projectId);
  const [search] = useDebounce(
    value.trim(),
    getEnvPublicConfig().NEXT_PUBLIC_KEYBOARD_INPUT_DEBOUNCE_TIME,
  );
  // Cursors belong to the list they came from: a Project filter's cursor
  // never pages the workspace list, however the filter changed.
  const [paging, setPaging] = useState<{
    projectId: string | null;
    pages: string[];
  }>({ projectId, pages: [] });
  const pages = paging.projectId === projectId ? paging.pages : [];
  const setPages = (next: string[]) => setPaging({ projectId, pages: next });
  const cursor = pages[pages.length - 1];
  const query = useQuery({
    enabled: !!session,
    queryKey: ["data-tables", workspaceId, archived, search, cursor, projectId],
    queryFn: () =>
      dataTableService.list({
        archived: archived ? "true" : "false",
        cursor,
        search: search || undefined,
        projectId: projectId ?? undefined,
      }),
    staleTime: 0,
    placeholderData: keepPreviousData,
  });
  async function pasteTable() {
    try {
      const text = await navigator.clipboard.readText();
      const copy = planPastedTable(text, t("list.pastedTitle"), (number) =>
        t("untitledColumn", { number }),
      );
      if (!copy) return void toast(t("list.pasteEmpty"));
      router.push(`/tables/${await finishTableCopy(copy)}`);
    } catch (error) {
      toast.error(
        error instanceof DOMException
          ? t("list.pasteBlocked")
          : tableError(error, t),
      );
    }
  }
  const items = query.data?.items ?? [];
  return (
    <div className="-m-4 flex h-[calc(100dvh-4rem)] min-w-0 flex-col">
      <div className="flex h-12 shrink-0 items-center gap-2 px-3.5">
        <h1 className="text-base font-semibold tracking-tight">
          {t("tables")}
        </h1>
        {projectId && (
          <span className="bg-accent inline-flex h-6 min-w-0 items-center gap-1.5 rounded-full ps-2.5 pe-1 text-xs">
            <FolderKanban aria-hidden className="size-3 shrink-0" />
            <span className="max-w-32 truncate md:max-w-56">
              {project?.name ?? "…"}
            </span>
            <button
              type="button"
              aria-label={t("project.showAll")}
              onClick={() => void setProjectId(null)}
              className="text-tertiary hover:text-foreground hover:bg-quinary hit-area grid size-4 place-items-center rounded-full"
            >
              <X aria-hidden className="size-3" />
            </button>
          </span>
        )}
        <div className="flex-1" />
        <label className="bg-accent flex h-7 w-40 items-center gap-1.5 rounded-md px-2 md:w-56">
          <Search aria-hidden className="text-muted-foreground size-3.5" />
          <input
            value={value}
            maxLength={200}
            onChange={(event) => {
              setValue(event.target.value);
              setPages([]);
            }}
            placeholder={t("searchPlaceholder")}
            aria-label={t("searchPlaceholder")}
            className="min-w-0 flex-1 bg-transparent text-sm outline-none"
          />
        </label>
        <Button
          size="sm"
          variant="ghost"
          className="hidden h-7 md:inline-flex"
          onClick={() => void pasteTable()}
        >
          {t("list.paste")}
        </Button>
        <TableCreateDialog
          key={workspaceId ?? "personal"}
          workspaceId={workspaceId}
        />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              size="icon"
              variant="ghost"
              className="size-10 md:size-8"
              aria-label={t("tableMenu")}
            >
              <MoreHorizontal aria-hidden className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuCheckboxItem
              checked={archived}
              onCheckedChange={(checked) => {
                setArchived(checked);
                setPages([]);
              }}
            >
              {t("list.showArchived")}
            </DropdownMenuCheckboxItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div className="border-border min-h-0 flex-1 overflow-auto border-t">
        <div
          className={cn(
            ROW,
            "border-border text-muted-foreground bg-background sticky top-0 z-10 h-8 border-b text-xs font-medium",
          )}
        >
          <span>{t("list.colName")}</span>
          <span>{t("list.colColumns")}</span>
          <span>{t("list.colUpdated")}</span>
        </div>
        {query.isPending &&
          Array.from({ length: 8 }, (_, i) => (
            <div key={i} className={cn(ROW, "border-border h-10 border-b")}>
              <Skeleton className="h-3 w-48" />
              <Skeleton className="h-3 w-16" />
              <Skeleton className="h-3 w-24" />
            </div>
          ))}
        {query.error && (
          <p role="alert" className="text-destructive p-4 text-sm">
            {tableError(query.error, t)}{" "}
            <button
              type="button"
              className="underline"
              onClick={() => void query.refetch()}
            >
              {t("retry")}
            </button>
          </p>
        )}
        {query.data && items.length === 0 && (
          <div className="flex flex-col items-center gap-3 px-6 py-16 text-center">
            <Table2 aria-hidden className="text-muted-foreground size-6" />
            <p className="text-muted-foreground max-w-sm text-sm">
              {search ? t("noMatches") : t("list.empty")}
            </p>
          </div>
        )}
        {items.map((table) => (
          <Link
            key={table.id}
            href={`/tables/${table.id}`}
            className={cn(
              ROW,
              "border-border hover:bg-accent focus-visible:bg-accent h-10 border-b text-sm outline-none",
            )}
          >
            <span className="flex min-w-0 items-center gap-2">
              <Table2
                aria-hidden
                className="text-muted-foreground size-3.5 shrink-0"
              />
              <span className="truncate font-medium">{table.title}</span>
            </span>
            <span className="text-muted-foreground tabular-nums">
              {t("columnCount", { count: table.columnCount })}
            </span>
            <span className="text-muted-foreground">
              {format.dateTime(new Date(table.updatedAt), {
                dateStyle: "medium",
              })}
            </span>
          </Link>
        ))}
        {(pages.length > 0 || query.data?.nextCursor) && (
          <div className="flex justify-end gap-2 p-3">
            {pages.length > 0 && (
              <Button size="sm" variant="outline" onClick={() => setPages([])}>
                {t("firstPage")}
              </Button>
            )}
            {query.data?.nextCursor && (
              <Button
                size="sm"
                variant="outline"
                // A cursor from the list shown before this one would skip rows.
                disabled={query.isPlaceholderData}
                onClick={() =>
                  setPages([...pages, query.data?.nextCursor ?? ""])
                }
              >
                {t("nextPage")}
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
