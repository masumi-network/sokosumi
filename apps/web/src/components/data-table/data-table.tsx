"use client";
"use no memo";

import {
  type ColumnDef,
  type ColumnFiltersState,
  type ColumnVisibilityState,
  flexRender,
  type OnChangeFn,
  type ReactTable,
  type RowData,
  type SortingState,
} from "@tanstack/react-table";
import { useTranslations } from "next-intl";
import * as React from "react";

import {
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";

import { useAppTable } from "./create-data-table-hook";
import type { DataTableFeatures } from "./data-table-features";
import DataTablePagination from "./data-table-pagination";

function getMinTableWidth<TData extends RowData>(
  table: ReactTable<DataTableFeatures, TData>,
) {
  return table.getVisibleLeafColumns().reduce((total, column) => {
    const minSize = column.columnDef.minSize ?? 0;
    return total + Math.max(column.getSize(), minSize);
  }, 0);
}

interface DataTableProps<TData extends RowData> {
  columns: ColumnDef<DataTableFeatures, TData, unknown>[];
  data: TData[];
  containerClassName?: string | undefined;
  tableClassName?: string | undefined;
  tableHeaderClassName?: string | undefined;
  showPagination?: boolean | undefined;
  enableRowSelection?: boolean | undefined;
  disableHover?: boolean | undefined;
  showRowsPerPage?: boolean | undefined;
  initialPageSize?: number | undefined;
  /** Kept in the table (so their sorting still applies) but not drawn. */
  hiddenColumns?: readonly string[] | undefined;
  defaultSort?: { id: string; desc: boolean }[];
  manualSorting?: boolean | undefined;
  sorting?: SortingState | undefined;
  onSortingChange?: OnChangeFn<SortingState> | undefined;
  rowClassName?: (row: TData) => string | undefined;
}

export default function DataTable<TData extends RowData>({
  columns,
  data,
  containerClassName,
  tableClassName,
  tableHeaderClassName,
  showPagination,
  enableRowSelection = true,
  disableHover = false,
  showRowsPerPage = true,
  initialPageSize,
  hiddenColumns,
  defaultSort,
  manualSorting = false,
  sorting: controlledSorting,
  onSortingChange,
  rowClassName,
}: DataTableProps<TData>) {
  const t = useTranslations("Components.DataTable.Data");

  const [rowSelection, setRowSelection] = React.useState({});
  const [columnVisibility, setColumnVisibility] =
    React.useState<ColumnVisibilityState>({});
  const [columnFilters, setColumnFilters] = React.useState<ColumnFiltersState>(
    [],
  );
  const [internalSorting, setInternalSorting] = React.useState<SortingState>(
    defaultSort ?? [],
  );
  const sorting = controlledSorting ?? internalSorting;
  const setSorting = onSortingChange ?? setInternalSorting;

  // TanStack Table's useAppTable returns functions that can't be memoized.
  // The "use no memo" directive above tells React Compiler to skip this component.
  const table = useAppTable({
    data,
    columns,
    state: {
      sorting,
      columnVisibility: hiddenColumns
        ? {
            ...columnVisibility,
            ...Object.fromEntries(hiddenColumns.map((id) => [id, false])),
          }
        : columnVisibility,
      rowSelection,
      columnFilters,
    },
    initialState: {
      pagination: {
        pageIndex: 0,
        pageSize: initialPageSize ?? 10,
      },
    },
    enableRowSelection,
    // Disable Shift range selection on row toggles.
    enableRowRangeSelection: false,
    onRowSelectionChange: setRowSelection,
    // When pagination UI is off, skip client page slicing (show all rows).
    manualPagination: !showPagination,
    manualSorting,
    onSortingChange: setSorting,
    onColumnFiltersChange: setColumnFilters,
    onColumnVisibilityChange: setColumnVisibility,
  });

  const rowModel = table.getRowModel();
  const minTableWidth = getMinTableWidth(table);

  const visibleLeafColumnsCount = table.getVisibleLeafColumns().length;

  const colSpan = visibleLeafColumnsCount;

  const renderedRows = rowModel.rows.map((row) => (
    <TableRow
      key={row.id}
      data-state={row.getIsSelected() && "selected"}
      className={cn(
        rowClassName?.(row.original),
        disableHover && "hover:bg-transparent",
      )}
    >
      {row.getVisibleCells().map((cell) => (
        <TableCell
          key={cell.id}
          className="p-2"
          style={{
            width: cell.column.getSize(),
            minWidth: cell.column.columnDef.minSize,
          }}
        >
          {flexRender(cell.column.columnDef.cell, cell.getContext())}
        </TableCell>
      ))}
    </TableRow>
  ));

  const tableElements = (
    <div className={cn("flex min-w-0 flex-col space-y-4", containerClassName)}>
      <div
        className={cn("app-scrollbar min-w-0 overflow-x-auto", tableClassName)}
      >
        <table
          className="w-full caption-bottom text-sm"
          style={{ minWidth: minTableWidth }}
        >
          <TableHeader
            className={cn("sticky top-0 z-10", tableHeaderClassName)}
          >
            {table.getHeaderGroups().map((headerGroup) => (
              <TableRow key={headerGroup.id}>
                {headerGroup.headers.map((header) => (
                  <TableHead
                    key={header.id}
                    colSpan={header.colSpan}
                    className="p-2"
                    style={{
                      width: header.getSize(),
                      minWidth: header.column.columnDef.minSize,
                    }}
                  >
                    {header.isPlaceholder
                      ? null
                      : flexRender(
                          header.column.columnDef.header,
                          header.getContext(),
                        )}
                  </TableHead>
                ))}
              </TableRow>
            ))}
          </TableHeader>
          <TableBody key={`table-body-${rowModel.rows?.length ?? 0}`}>
            {rowModel.rows?.length ? (
              renderedRows
            ) : (
              <TableRow>
                <TableCell colSpan={colSpan} className="h-24 p-2 text-center">
                  {t("noResults")}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </table>
      </div>
      {showPagination && (
        <DataTablePagination
          table={table}
          enableRowSelection={enableRowSelection}
          showRowsPerPage={showRowsPerPage}
        />
      )}
    </div>
  );

  return tableElements;
}
