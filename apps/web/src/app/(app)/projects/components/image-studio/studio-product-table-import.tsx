import type { StudioProduct } from "@sokosumi/core-client";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { tableRows } from "@/app/drive/tables/table-csv";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { useSession } from "@/lib/auth/auth.client";
import { dataTableService } from "@/lib/services/data-table.client";

import {
  guessProductColumns,
  newCatalogProducts,
  productsFromTableRows,
  STUDIO_PRODUCT_FIELDS,
  type StudioProductColumns,
  type StudioProductField,
} from "./studio-product-table";

const SELECT_CLASS =
  "border-input bg-background text-foreground focus-visible:ring-ring h-9 w-full rounded-md border px-3 text-sm focus-visible:ring-2";

const FIELD_LABEL: Record<StudioProductField, string> = {
  name: "name",
  description: "productDescription",
  price: "price",
  url: "productUrl",
  imageUrl: "imageUrl",
};

export interface StudioTableImport {
  products: StudioProduct[];
  table: string;
  withoutName: number;
  droppedLinks: number;
}

/** Picks a Files Table and maps its columns onto catalog products. */
export function StudioProductTableImport({
  catalog,
  disabled,
  limit,
  onImport,
}: {
  /** The catalog as edited now, unsaved changes included. */
  catalog: StudioProduct[];
  disabled: boolean;
  limit: number;
  onImport: (result: StudioTableImport) => void;
}) {
  const t = useTranslations("App.Studio.ProductCatalog");
  const { data: session } = useSession();
  const workspaceId = session
    ? (session.session.activeOrganizationId ?? "personal")
    : null;
  const [tableId, setTableId] = useState("");
  const tables = useInfiniteQuery({
    queryKey: ["data-tables", workspaceId, "studio-products"],
    queryFn: ({ pageParam }) =>
      dataTableService.list({ archived: "false", cursor: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    enabled: workspaceId !== null,
  });
  const items = tables.data?.pages.flatMap((page) => page.items) ?? [];

  if (tables.isError && !tables.data) {
    return (
      <p role="alert" className="text-destructive text-sm">
        {t("tablesError")}
      </p>
    );
  }
  if (tables.isSuccess && items.length === 0) {
    return (
      <p className="text-muted-foreground text-sm">
        {t("noTables")}{" "}
        <Link
          className="text-foreground underline underline-offset-2"
          href="/tables"
        >
          {t("openTables")}
        </Link>
      </p>
    );
  }

  return (
    <div className="border-border min-w-0 space-y-3 rounded-lg border p-3">
      <div className="space-y-1.5">
        <Label htmlFor="studio-product-table">{t("table")}</Label>
        <select
          className={SELECT_CLASS}
          disabled={disabled || tables.isPending}
          id="studio-product-table"
          onChange={(event) => setTableId(event.currentTarget.value)}
          value={tableId}
        >
          <option value="">
            {tables.isPending ? t("loadingTables") : t("chooseTable")}
          </option>
          {items.map((table) => (
            <option key={table.id} value={table.id}>
              {table.title}
            </option>
          ))}
        </select>
        {tables.isFetchNextPageError ? (
          <p role="alert" className="text-destructive text-sm">
            {t("moreTablesError")}
          </p>
        ) : null}
        {tables.hasNextPage ? (
          <Button
            loading={tables.isFetchingNextPage}
            onClick={() => void tables.fetchNextPage()}
            size="sm"
            type="button"
            variant="ghost"
          >
            {t("moreTables")}
          </Button>
        ) : null}
      </div>
      {tableId ? (
        <TableColumnsSection
          disabled={disabled}
          key={tableId}
          onImport={onImport}
          catalog={catalog}
          limit={limit}
          tableId={tableId}
          workspaceId={workspaceId}
        />
      ) : null}
    </div>
  );
}

/** Reads one Table's rows and maps its columns; remounted per Table. */
function TableColumnsSection({
  catalog,
  disabled,
  limit,
  onImport,
  tableId,
  workspaceId,
}: {
  catalog: StudioProduct[];
  disabled: boolean;
  limit: number;
  onImport: (result: StudioTableImport) => void;
  tableId: string;
  workspaceId: string | null;
}) {
  const t = useTranslations("App.Studio.ProductCatalog");
  const [overrides, setOverrides] = useState<Partial<StudioProductColumns>>({});
  const rows = useQuery({
    queryKey: ["data-tables", workspaceId, "studio-product-rows", tableId],
    queryFn: async () => {
      const table = await dataTableService.get(tableId);
      return {
        title: table.title,
        rows: await tableRows(table.id, table.columns, { archived: false }),
      };
    },
    enabled: workspaceId !== null,
    retry: false,
    gcTime: 0,
  });

  if (rows.isError) {
    return (
      <p role="alert" className="text-destructive text-sm">
        {t("tableError")}
      </p>
    );
  }
  if (!rows.data) {
    return (
      <p className="text-muted-foreground text-sm" role="status">
        {t("readingTable")}
      </p>
    );
  }
  const { title, rows: read } = rows.data;
  if (!read) {
    return (
      <p role="alert" className="text-destructive text-sm">
        {t("tableTooLarge")}
      </p>
    );
  }

  const header = read[0]?.map(String) ?? [];
  const columns = { ...guessProductColumns(header), ...overrides };
  const result = productsFromTableRows(read, columns);
  const named = result.products.length;
  const fits = newCatalogProducts(result.products, catalog, limit).length;

  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        {STUDIO_PRODUCT_FIELDS.map((field) => (
          <div className="min-w-0 space-y-1.5" key={field}>
            <Label htmlFor={`studio-table-${field}`}>
              {t(FIELD_LABEL[field])}
            </Label>
            <select
              className={SELECT_CLASS}
              disabled={disabled}
              id={`studio-table-${field}`}
              onChange={(event) => {
                const value = event.currentTarget.value;
                setOverrides((current) => ({
                  ...current,
                  [field]: value === "" ? null : Number(value),
                }));
              }}
              value={columns[field] ?? ""}
            >
              <option value="">{t("notUsed")}</option>
              {header.map((name, index) => (
                // Columns are picked by position; names can repeat.
                <option key={`${index}-${name}`} value={index}>
                  {name}
                </option>
              ))}
            </select>
          </div>
        ))}
      </div>
      <p className="text-muted-foreground text-xs">
        {t("tableRows", { rows: read.length - 1, named })}{" "}
        {fits < named
          ? t("tableOverLimit", { count: named - fits, limit })
          : t("tableNote")}
      </p>
      <Button
        disabled={disabled || fits === 0}
        onClick={() => onImport({ ...result, table: title })}
        size="sm"
        type="button"
        variant="secondary"
      >
        {fits < named
          ? t("addSomeFromTable", { count: fits, total: named })
          : t("addFromTable", { count: fits })}
      </Button>
    </>
  );
}
