"use client";
import type { TableColumn, TableRow } from "@sokosumi/core-client";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ArrowDown,
  ArrowUp,
  Calendar,
  ChevronDown,
  CircleChevronDown,
  Clock,
  Hash,
  Link as LinkIcon,
  List,
  Mail,
  Plus,
  SquareCheck,
  Type,
} from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import {
  type CSSProperties,
  type ReactNode,
  type RefObject,
  useState,
  useSyncExternalStore,
} from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { columnOffsets, GUTTER, HEAD } from "./sheet-layout";
import { type ColumnLayout, columnWidth } from "./table-layout";
import {
  lastUpdatedFormat,
  tableUrlLabel,
  tableValueText,
} from "./table-value";
import type { useSheet } from "./use-sheet";

type Column = TableColumn & ColumnLayout;
type Sheet = ReturnType<typeof useSheet>;

const GLYPH: Record<TableColumn["type"], typeof Type> = {
  text: Type,
  long_text: Type,
  number: Hash,
  date: Calendar,
  checkbox: SquareCheck,
  url: LinkIcon,
  email: Mail,
  single_select: CircleChevronDown,
  multiple_select: List,
  last_updated: Clock,
};
/** Option tints: the category palette, one step apart, in both themes. */
const TINT = [
  "bg-chart-1-quinary",
  "bg-chart-2-quinary",
  "bg-chart-3-quinary",
  "bg-chart-4-quinary",
  "bg-chart-5-quinary",
];
const DOT = [
  "bg-chart-1",
  "bg-chart-2",
  "bg-chart-3",
  "bg-chart-4",
  "bg-chart-5",
];

function Pill({ column, option }: { column: Column; option: string }) {
  const index = Math.max(0, column.options?.indexOf(option) ?? 0) % TINT.length;
  return (
    <span
      className={cn(
        "text-foreground inline-flex h-5 max-w-full items-center gap-1.5 rounded-full px-2 text-xs font-medium",
        TINT[index],
      )}
    >
      <span
        aria-hidden
        className={cn("size-1.5 shrink-0 rounded-full", DOT[index])}
      />
      <span className="truncate">{option}</span>
    </span>
  );
}

function CellValue({
  column,
  row,
  wrap,
}: {
  column: Column;
  row: TableRow;
  wrap: boolean;
}) {
  const format = useFormatter();
  const value = row.values[column.id];
  const text = tableValueText(value);
  if (column.type === "last_updated") {
    const at = new Date(row.updatedAt);
    return (
      <span className="text-muted-foreground">
        {format.dateTime(at, lastUpdatedFormat(at, new Date()))}
      </span>
    );
  }
  if (column.type === "checkbox")
    return (
      <span
        data-chk
        className={cn(
          "inline-grid size-4 place-items-center rounded-sm border-2",
          value === true
            ? "border-foreground bg-foreground text-background"
            : "border-tertiary",
        )}
      >
        {value === true && (
          <svg
            viewBox="0 0 16 16"
            className="size-2.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
          >
            <path d="m3 8.5 3.2 3L13 4.5" />
          </svg>
        )}
      </span>
    );
  if (!text) return null;
  if (column.type === "single_select" || column.type === "multiple_select")
    return (
      <span className="flex min-w-0 gap-1 overflow-hidden">
        {(Array.isArray(value) ? value : [text]).map((option) => (
          <Pill key={option} column={column} option={option} />
        ))}
      </span>
    );
  if (column.type === "url" || column.type === "email")
    return (
      <a
        href={column.type === "email" ? `mailto:${text}` : text}
        target={column.type === "url" ? "_blank" : undefined}
        rel="noopener noreferrer"
        tabIndex={-1}
        // A plain click selects; Cmd/Ctrl-click opens, as in Sheets.
        onClick={(event) => {
          if (!event.metaKey && !event.ctrlKey) event.preventDefault();
        }}
        className="text-sheet-link decoration-quaternary truncate underline underline-offset-[3px]"
      >
        {column.type === "url" ? tableUrlLabel(text) : text}
      </a>
    );
  return (
    <span
      className={cn(
        column.type === "number" && "tabular-nums",
        wrap ? "whitespace-pre-line break-words" : "truncate",
      )}
    >
      {text}
    </span>
  );
}

/**
 * The sheet: a virtualised grid that holds focus itself. Header, row-number
 * gutter and the first column stick; only the rows in view are in the DOM.
 */
export function SheetGrid({
  columns,
  rows,
  sheet,
  rowHeight,
  frozen,
  sort,
  readOnly,
  hasMore,
  loading,
  title,
  scroller: root,
  marks,
  activeMark,
  onMore,
  onAddRow,
  onAddColumn,
  renderColumnMenu,
  renaming,
  onRename,
  onResize,
  onResizePreview,
  onFit,
}: {
  columns: Column[];
  rows: TableRow[];
  sheet: Sheet;
  rowHeight: number;
  frozen: number;
  sort: { columnId: string; direction: "asc" | "desc" } | null;
  readOnly: boolean;
  hasMore: boolean;
  loading: boolean;
  title: string;
  scroller: RefObject<HTMLDivElement | null>;
  /** `row:col` of find matches in the loaded rows, and the current one. */
  marks: Set<string>;
  activeMark?: { r: number; c: number };
  onMore: () => void;
  onAddRow: () => void;
  onAddColumn: () => void;
  renderColumnMenu: (column: Column, index: number) => ReactNode;
  renaming: string | null;
  onRename: (columnId: string, name: string | null) => void;
  onResize: (columnId: string, width: number) => void;
  onResizePreview: (columnId: string, width: number) => void;
  onFit: (columnId: string) => void;
}) {
  const t = useTranslations("App.Tables");
  const [scrolled, setScrolled] = useState(false);
  const [mobileEdit, setMobileEdit] = useState(false);
  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: () => root.current,
    estimateSize: () => rowHeight,
    overscan: 12,
    scrollPaddingStart: HEAD,
  });

  // On a phone a wide first column would leave nothing to scroll into view.
  const narrow = useSyncExternalStore(
    (notify) => {
      const query = window.matchMedia("(max-width: 639px)");
      query.addEventListener("change", notify);
      return () => query.removeEventListener("change", notify);
    },
    () => window.matchMedia("(max-width: 639px)").matches,
    () => false,
  );
  const widths = columns.map((column, i) =>
    narrow && i < frozen
      ? Math.min(columnWidth(column), 140)
      : columnWidth(column),
  );
  const offsets = columnOffsets(widths);
  const total = offsets.length
    ? offsets[offsets.length - 1] + widths[widths.length - 1]
    : GUTTER;
  const items = virtual.getVirtualItems();

  const range = sheet.range;
  const rowsAll =
    range && rows.length && range.r0 === 0 && range.r1 === rows.length - 1;
  const colsAll =
    range &&
    columns.length &&
    range.c0 === 0 &&
    range.c1 === columns.length - 1;
  const stickyAt = (i: number): CSSProperties | undefined =>
    i < frozen
      ? { position: "sticky", left: offsets[i], zIndex: 10 }
      : undefined;
  const lastFrozen = frozen - 1;
  const shadow = (i: number) =>
    i === lastFrozen && scrolled ? "shadow-sm" : "";

  function editor(column: Column, rowIndex: number) {
    const done = (go?: "up" | "down" | "left" | "right", value?: string) =>
      sheet.commitEdit(go, value);
    if (column.type === "single_select")
      return (
        <select
          // biome-ignore lint/a11y/noAutofocus: the editor opens on purpose
          autoFocus
          aria-label={column.name}
          value={sheet.edit?.text ?? ""}
          onChange={(event) => done(undefined, event.target.value)}
          onBlur={() => sheet.cancelEdit(true)}
          onKeyDown={(event) => {
            if (event.key === "Escape") sheet.cancelEdit();
          }}
          className="bg-background text-foreground absolute inset-0 z-30 w-full px-2 text-sm outline-2 -outline-offset-2 outline-ring"
        >
          <option value="" />
          {column.options?.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      );
    return (
      <input
        // biome-ignore lint/a11y/noAutofocus: the editor opens on purpose
        autoFocus
        ref={(node) => {
          if (node && document.activeElement === node && !node.dataset.ready) {
            node.dataset.ready = "1";
            node.setSelectionRange(node.value.length, node.value.length);
          }
        }}
        aria-label={column.name}
        aria-rowindex={rowIndex + 2}
        value={sheet.edit?.text ?? ""}
        onChange={(event) => sheet.setEdit({ text: event.target.value })}
        onBlur={(event) => {
          if (event.currentTarget.dataset.done) return;
          sheet.commitEdit(undefined, undefined, true);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          const input = event.currentTarget;
          if (event.key === "Escape") {
            input.dataset.done = "1";
            sheet.cancelEdit();
          } else if (event.key === "Enter" || event.key === "Tab") {
            event.preventDefault();
            input.dataset.done = "1";
            done(
              event.key === "Tab"
                ? event.shiftKey
                  ? "left"
                  : "right"
                : event.shiftKey
                  ? "up"
                  : "down",
            );
          }
        }}
        className={cn(
          "bg-background text-foreground absolute inset-0 z-30 w-full px-2.5 text-sm outline-2 -outline-offset-2 outline-ring",
          column.type === "number" && "text-right tabular-nums",
        )}
      />
    );
  }

  const cursor = sheet.selection?.focus;
  const touch = () => window.matchMedia("(pointer: coarse)").matches;

  return (
    <div
      ref={root}
      role="grid"
      aria-label={title}
      aria-rowcount={rows.length + 1}
      aria-colcount={columns.length}
      aria-activedescendant={
        cursor ? `cell-${cursor.row}-${cursor.col}` : undefined
      }
      aria-multiselectable
      tabIndex={0}
      {...sheet.props}
      onScroll={(event) => {
        const el = event.currentTarget;
        setScrolled(el.scrollLeft > 0);
        // Load the next page a few screens before the end.
        if (
          hasMore &&
          !loading &&
          el.scrollHeight - el.scrollTop - el.clientHeight < 40 * rowHeight
        )
          onMore();
      }}
      onPointerUp={(event) => {
        // On touch a second tap on the cursor cell opens the editor sheet.
        if (event.pointerType === "mouse" || !touch() || !cursor) return;
        const el = (event.target as HTMLElement).closest<HTMLElement>(
          "[data-r][data-c]",
        );
        if (
          el &&
          +(el.dataset.r ?? -1) === cursor.row &&
          +(el.dataset.c ?? -1) === cursor.col &&
          !sheet.multi
        ) {
          sheet.startEdit();
          setMobileEdit(true);
        }
      }}
      className="app-scrollbar bg-background relative min-h-0 flex-1 overflow-auto outline-none select-none focus-visible:outline-none"
      style={{ contain: "strict" }}
    >
      <div
        className="relative"
        style={{
          width: total + GUTTER,
          height: HEAD + virtual.getTotalSize() + rowHeight,
        }}
      >
        <div
          role="row"
          aria-rowindex={1}
          className="bg-background sticky top-0 z-20 flex"
          style={{ height: HEAD, width: total + GUTTER }}
        >
          <div
            role="columnheader"
            aria-label={t("sheet.rowNumbers")}
            className="bg-background border-border sticky start-0 z-30 shrink-0 border-e border-b"
            style={{ width: GUTTER }}
          />
          {columns.map((column, i) => {
            const Glyph = GLYPH[column.type];
            const selected = !!(range && i >= range.c0 && i <= range.c1);
            const whole = selected && rowsAll;
            return (
              <div
                key={column.id}
                role="columnheader"
                aria-colindex={i + 1}
                aria-selected={!!whole}
                aria-sort={
                  sort?.columnId === column.id
                    ? sort.direction === "asc"
                      ? "ascending"
                      : "descending"
                    : undefined
                }
                data-h={i}
                className={cn(
                  "group/head border-border bg-background text-muted-foreground relative flex shrink-0 items-center gap-1.5 border-e border-b px-2.5 text-xs font-medium",
                  whole && "bg-sheet-selection text-foreground",
                  selected && !whole && "text-foreground",
                  shadow(i),
                )}
                style={{ width: widths[i], ...stickyAt(i) }}
                onDoubleClick={() =>
                  !readOnly && onRename(column.id, column.name)
                }
              >
                <Glyph aria-hidden className="size-3.5 shrink-0 opacity-70" />
                {renaming === column.id ? (
                  <input
                    // biome-ignore lint/a11y/noAutofocus: rename opens on purpose
                    autoFocus
                    defaultValue={column.name}
                    aria-label={t("rename")}
                    onFocus={(event) => event.currentTarget.select()}
                    onBlur={(event) =>
                      onRename(column.id, event.currentTarget.value)
                    }
                    onKeyDown={(event) => {
                      if (
                        event.nativeEvent.isComposing ||
                        event.keyCode === 229
                      ) {
                        return;
                      }
                      if (event.key === "Enter") event.currentTarget.blur();
                      if (event.key === "Escape") onRename(column.id, null);
                    }}
                    className="bg-background text-foreground min-w-0 flex-1 text-xs font-medium outline-2 outline-ring"
                  />
                ) : (
                  <span
                    className="min-w-0 flex-1 truncate"
                    title={column.description || column.name}
                  >
                    {column.name}
                  </span>
                )}
                {sort?.columnId === column.id && (
                  <span className="bg-primary text-primary-foreground grid size-4 shrink-0 place-items-center rounded-sm">
                    {sort.direction === "asc" ? (
                      <ArrowUp
                        aria-label={t("sortAscending")}
                        className="size-3"
                      />
                    ) : (
                      <ArrowDown
                        aria-label={t("sortDescending")}
                        className="size-3"
                      />
                    )}
                  </span>
                )}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      aria-label={t("columnMenu", { column: column.name })}
                      className={cn(
                        "text-tertiary hover:bg-accent hover:text-foreground hit-area focus-visible:ring-ring grid size-5 shrink-0 place-items-center rounded-sm opacity-0 transition-opacity duration-100 outline-hidden motion-reduce:transition-none group-hover/head:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 data-[state=open]:opacity-100 pointer-coarse:opacity-100",
                        selected && "opacity-100",
                      )}
                    >
                      <ChevronDown aria-hidden className="size-3.5" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start" className="min-w-52">
                    {renderColumnMenu(column, i)}
                  </DropdownMenuContent>
                </DropdownMenu>
                {!readOnly && (
                  <div
                    data-resize
                    role="separator"
                    aria-orientation="vertical"
                    aria-label={t("resizeColumn", { column: column.name })}
                    className="absolute inset-y-0 -end-1 z-10 w-2 cursor-col-resize"
                    onDoubleClick={(event) => {
                      event.stopPropagation();
                      onFit(column.id);
                    }}
                    onMouseDown={(event) => {
                      event.preventDefault();
                      const startX = event.clientX;
                      const start = widths[i];
                      let width = start;
                      const move = (e: MouseEvent) => {
                        width = Math.max(
                          48,
                          Math.min(800, start + e.clientX - startX),
                        );
                        onResizePreview(column.id, width);
                      };
                      const up = () => {
                        window.removeEventListener("mousemove", move);
                        window.removeEventListener("mouseup", up);
                        if (width !== start) onResize(column.id, width);
                      };
                      window.addEventListener("mousemove", move);
                      window.addEventListener("mouseup", up);
                    }}
                  />
                )}
              </div>
            );
          })}
          {!readOnly && (
            <button
              type="button"
              aria-label={t("addColumn")}
              onClick={onAddColumn}
              className="text-tertiary hover:bg-accent hover:text-foreground border-border grid shrink-0 place-items-center border-e border-b"
              style={{ width: GUTTER }}
            >
              <Plus aria-hidden className="size-4" />
            </button>
          )}
        </div>
        {items.map((item) => {
          const row = rows[item.index];
          if (!row) return null;
          const rowSelected = !!(
            range &&
            item.index >= range.r0 &&
            item.index <= range.r1
          );
          const whole = rowSelected && colsAll;
          return (
            <div
              key={row.id}
              role="row"
              aria-rowindex={item.index + 2}
              aria-selected={whole || undefined}
              className="absolute start-0 flex"
              style={{
                top: HEAD + item.start,
                height: rowHeight,
                width: total,
              }}
            >
              <div
                role="rowheader"
                data-rn={item.index}
                className={cn(
                  "bg-background border-border text-tertiary sticky start-0 z-10 shrink-0 border-e border-b pe-2 text-end text-2xs leading-none tabular-nums",
                  whole && "bg-sheet-selection text-foreground",
                  rowSelected && !whole && "text-foreground",
                )}
                style={{ width: GUTTER, lineHeight: `${rowHeight}px` }}
              >
                {item.index + 1}
              </div>
              {columns.map((column, c) => {
                const isCursor = cursor?.row === item.index && cursor.col === c;
                const inside =
                  sheet.inRange(item.index, c) || sheet.inFill(item.index, c);
                const corner =
                  !sheet.edit &&
                  !readOnly &&
                  !!range &&
                  item.index === range.r1 &&
                  c === range.c1;
                const marked = marks.has(`${item.index}:${c}`);
                const current =
                  activeMark?.r === item.index && activeMark.c === c;
                return (
                  <div
                    key={column.id}
                    id={`cell-${item.index}-${c}`}
                    role="gridcell"
                    aria-colindex={c + 1}
                    aria-selected={isCursor || inside}
                    aria-readonly={readOnly || undefined}
                    data-r={item.index}
                    data-c={c}
                    className={cn(
                      "border-border bg-background relative flex shrink-0 items-center border-e border-b px-2.5 text-sm",
                      column.type === "number" && "justify-end text-right",
                      marked && (current ? "bg-chart-3" : "bg-chart-3-quinary"),
                      inside && "bg-sheet-selection",
                      isCursor &&
                        "z-20 outline-2 -outline-offset-2 outline-ring",
                      shadow(c),
                    )}
                    style={{ width: widths[c], ...stickyAt(c) }}
                  >
                    {isCursor && sheet.edit && !mobileEdit ? (
                      editor(column, item.index)
                    ) : (
                      <CellValue
                        column={column}
                        row={row}
                        wrap={column.wrap === true}
                      />
                    )}
                    {corner && (
                      <span
                        data-fh
                        className="bg-foreground border-background absolute -end-1 -bottom-1 z-30 size-2.5 cursor-crosshair rounded-xs border-2"
                      />
                    )}
                  </div>
                );
              })}
            </div>
          );
        })}
        {!readOnly && !loading && !hasMore && (
          <button
            type="button"
            onClick={onAddRow}
            className="text-tertiary hover:bg-accent hover:text-foreground border-border absolute start-0 flex items-center border-b text-sm"
            style={{
              top: HEAD + virtual.getTotalSize(),
              height: rowHeight,
              width: total,
            }}
          >
            <span className="sticky start-0 flex items-center gap-2 ps-3.5">
              <Plus aria-hidden className="size-3.5" />
              {t("sheet.newRow")}
            </span>
          </button>
        )}
      </div>
      <Sheet
        open={mobileEdit && !!sheet.edit}
        onOpenChange={(open) => {
          if (!open) {
            sheet.cancelEdit();
            setMobileEdit(false);
          }
        }}
      >
        <SheetContent side="bottom" className="gap-3 p-4">
          <SheetHeader className="p-0">
            <SheetTitle>{cursor ? columns[cursor.col]?.name : ""}</SheetTitle>
          </SheetHeader>
          <Input
            // biome-ignore lint/a11y/noAutofocus: the sheet opens to type
            autoFocus
            value={sheet.edit?.text ?? ""}
            onChange={(event) => sheet.setEdit({ text: event.target.value })}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) {
                return;
              }
              if (event.key === "Enter") {
                sheet.commitEdit();
                setMobileEdit(false);
              }
            }}
            aria-label={cursor ? columns[cursor.col]?.name : undefined}
          />
        </SheetContent>
      </Sheet>
    </div>
  );
}
