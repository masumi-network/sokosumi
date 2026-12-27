"use client";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { FolderKanban, Table2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { useQueryState } from "nuqs";
import { useState } from "react";
import { toast } from "sonner";
import { useDebounce } from "use-debounce";
import { useSelectedScopeProject } from "@/app/components/project-scope/use-scope-projects";
import { PageEmpty } from "@/components/common/page-empty";
import { ListTableSkeleton } from "@/components/list-page-skeleton";
import { type ListColumn, ListRow, ListTable } from "@/components/list-table";
import { PageHeader } from "@/components/page-header";
import { PageSearchField } from "@/components/page-search-field";
import { Button } from "@/components/ui/button";
import { ChipRemoveButton } from "@/components/ui/chip-remove-button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { getEnvPublicConfig } from "@/config/env.public";
import { useSession } from "@/lib/auth/auth.client";
import { dataTableService } from "@/lib/services/data-table.client";
import { finishTableCopy } from "./table-copy";
import { TableCreateDialog } from "./table-create-dialog";
import { planPastedTable } from "./table-paste-create";
import { tableError } from "./table-value";

/**
 * The Tables tab: every table of the workspace as one quiet list.
 */
export function TablesPage() {
  const t = useTranslations("App.Tables");
  const tSearch = useTranslations("App.PageSearch");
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
    // The rows carry the search they answer, so paging or a filter change
    // keeps the field still while the shown rows already match the search.
    queryFn: async () => ({
      ...(await dataTableService.list({
        archived: archived ? "true" : "false",
        cursor,
        search: search || undefined,
        projectId: projectId ?? undefined,
      })),
      search,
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
  const searching =
    search !== value.trim() ||
    (query.isPlaceholderData && query.data?.search !== search) ||
    (query.isPending && search !== "");
  const setView = (next: string) => {
    setArchived(next === "archived");
    setPages([]);
  };
  // The last answer stands in while the next one loads: no rows in it says
  // nothing about the list to come.
  const isEmpty =
    !!query.data && !query.isPlaceholderData && items.length === 0;
  // A later page can empty behind its cursor: a table moved up the list, or
  // left it. The list itself is not empty, so start it over.
  if (isEmpty && pages.length > 0) setPages([]);
  // The page's own first step stands in the empty list, not in the header.
  const isFirstUse =
    isEmpty && pages.length === 0 && !archived && !value.trim() && !search;
  const columns: ListColumn<"columns" | "updated">[] = [
    {
      id: "columns",
      label: t("list.colColumns"),
      className: "hidden w-28 @xl/list:table-cell",
    },
    {
      id: "updated",
      label: t("list.colUpdated"),
      className: "w-32 @xl/list:w-48",
    },
  ];
  const paste = (
    <Button
      size={isFirstUse ? undefined : "sm"}
      variant="outline"
      className={isFirstUse ? undefined : "hidden md:inline-flex"}
      onClick={() => void pasteTable()}
    >
      {t("list.paste")}
    </Button>
  );
  const create = (
    <TableCreateDialog
      key={workspaceId ?? "personal"}
      workspaceId={workspaceId}
      primary={isFirstUse}
    />
  );
  return (
    <div className="flex min-w-0 flex-col">
      <PageHeader
        title={t("tables")}
        actions={
          isFirstUse ? null : (
            <>
              {paste}
              {create}
            </>
          )
        }
        search={
          query.isPending ||
          items.length > 0 ||
          value ||
          search ||
          query.isPlaceholderData ? (
            <PageSearchField
              inHeader
              value={value}
              loading={searching}
              maxLength={200}
              onValueChange={(next) => {
                setValue(next);
                setPages([]);
              }}
              placeholder={t("searchPlaceholder")}
            />
          ) : null
        }
        tabs={
          <ToggleGroup
            type="single"
            aria-label={t("tables")}
            value={archived ? "archived" : "active"}
            onValueChange={(next) => {
              // Clicking the selected view again would clear it; keep it.
              if (next) setView(next);
            }}
          >
            <ToggleGroupItem value="active">{t("active")}</ToggleGroupItem>
            <ToggleGroupItem value="archived">{t("archived")}</ToggleGroupItem>
          </ToggleGroup>
        }
      />
      {/* Its own row: in the toolbar a phone squeezed the name away. */}
      {projectId && (
        <div className="flex shrink-0 pb-3">
          <span className="bg-accent inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full ps-2.5 text-xs">
            <FolderKanban aria-hidden className="size-3 shrink-0" />
            <span className="min-w-0 truncate">{project?.name ?? "…"}</span>
            <ChipRemoveButton
              aria-label={t("project.showAll")}
              onClick={() => void setProjectId(null)}
            />
          </span>
        </div>
      )}
      {query.error && query.data ? (
        <div role="alert" className="flex items-center gap-2 pb-3 text-sm">
          <p className="text-destructive">{t("list.loadError")}</p>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void query.refetch()}
          >
            {t("retry")}
          </Button>
        </div>
      ) : null}
      {query.isPending || (query.isPlaceholderData && items.length === 0) ? (
        <ListTableSkeleton />
      ) : query.error && !query.data ? (
        <PageEmpty
          kind="error"
          title={t("list.loadError")}
          description={tableError(query.error, t)}
          action={
            <Button variant="outline" onClick={() => void query.refetch()}>
              {t("retry")}
            </Button>
          }
        />
      ) : !isEmpty ? (
        <ListTable
          label={t("tables")}
          title={t("list.colName")}
          columns={columns}
          footer={
            pages.length > 0 || query.data?.nextCursor ? (
              <div className="flex justify-end gap-2">
                {pages.length > 0 && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setPages([])}
                  >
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
            ) : null
          }
        >
          {items.map((table) => (
            <ListRow
              key={table.id}
              columns={columns}
              href={`/tables/${table.id}`}
              lead={
                <Table2 aria-hidden className="text-muted-foreground size-4" />
              }
              title={table.title}
              cells={{
                columns: t("columnCount", { count: table.columnCount }),
                updated: format.dateTime(new Date(table.updatedAt), {
                  dateStyle: "medium",
                }),
              }}
            />
          ))}
        </ListTable>
      ) : search ? (
        <PageEmpty
          kind="none"
          title={t("noMatches")}
          description={tSearch("noMatchesDescription", { query: search })}
          action={
            <Button variant="outline" onClick={() => setValue("")}>
              {tSearch("clear")}
            </Button>
          }
        />
      ) : archived ? (
        <PageEmpty
          kind="first"
          icon={Table2}
          title={t("list.archivedEmpty")}
          description={t("list.archivedEmptyDescription")}
        />
      ) : (
        <PageEmpty
          kind="first"
          icon={Table2}
          title={t("empty")}
          description={t("list.emptyDescription")}
          action={
            <>
              {create}
              {paste}
            </>
          }
        />
      )}
    </div>
  );
}
