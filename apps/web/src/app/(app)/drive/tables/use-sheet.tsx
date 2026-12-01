"use client";
import type { TableColumn, TableRow } from "@sokosumi/core-client";
import { useTranslations } from "next-intl";
import { type RefObject, useRef, useState } from "react";
import { toast } from "sonner";
import { useEventListener } from "@/hooks/effects/use-event-listener";
import { parseTsv, serializeTsv } from "./sheet-clipboard";
import {
  bounds,
  type Cell,
  cellSelection,
  clampSelection,
  contains,
  type Direction,
  move,
  type Selection,
  selectAll,
  selectColumn,
  selectRow,
} from "./sheet-selection";
import { selectionStats } from "./sheet-stats";
import { createUndoStack, type UndoStep } from "./sheet-undo";
import { parseTableInput, tableError, tableValueText } from "./table-value";

type Value = TableRow["values"][string];
type Body = {
  insert?: { values: Record<string, Value> }[];
  patch?: { id: string; version: number; values: Record<string, Value> }[];
};

const ARROWS: Record<string, Direction> = {
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
};
const GRID_CELL = "td[role=gridcell][data-row]";
const SKIP_DRAG = "input,textarea,select,button,a,[role=checkbox]";

/**
 * The spreadsheet layer over the grid: a range selection, the keys Sheets has
 * for it, clipboard in TSV, fill, and a session undo. Cells keep their own
 * editors; this layer only reads the page's rows and writes through `send`.
 */
export function useSheet({
  grid,
  rows,
  columns,
  readOnly,
  hasMore,
  getRows,
  run,
  send,
}: {
  grid: RefObject<HTMLElement | null>;
  rows: TableRow[];
  columns: TableColumn[];
  readOnly: boolean;
  /** More pages follow, so a paste cannot add rows here. */
  hasMore: boolean;
  getRows: () => TableRow[];
  run: (action: () => Promise<unknown>, slot?: string) => Promise<void>;
  send: (body: Body, slot: string) => Promise<unknown>;
}) {
  const t = useTranslations("App.Tables.sheet");
  const te = useTranslations("App.Tables");
  const [raw, setSel] = useState<Selection | null>(null);
  const [undo] = useState(createUndoStack);
  const [, setTick] = useState(0);
  const drag = useRef(false);
  const extending = useRef(false);
  const size = { rows: rows.length, cols: columns.length };
  const sel = raw && size.rows && size.cols ? clampSelection(raw, size) : null;
  const range = sel && bounds(sel);
  const multi = !!range && (range.r0 !== range.r1 || range.c0 !== range.c1);

  const text = (r: number, c: number) =>
    tableValueText(rows[r]?.values[columns[c]?.id]);
  const writable = (r: number, c: number) =>
    !readOnly && columns[c]?.type !== "last_updated" && !rows[r]?.archivedAt;

  function cellAt(target: EventTarget | null): Cell | null {
    const el = (target as Element | null)?.closest?.(GRID_CELL);
    if (!el) return null;
    const row = rows.findIndex(
      (item) => item.id === el.getAttribute("data-row"),
    );
    const col = columns.findIndex(
      (column) => column.id === el.getAttribute("data-column"),
    );
    return row < 0 || col < 0 ? null : { row, col };
  }
  function focusCell({ row, col }: Cell) {
    const el = grid.current?.querySelector<HTMLElement>(
      `td[data-row="${CSS.escape(rows[row].id)}"][data-column="${CSS.escape(columns[col].id)}"]`,
    );
    extending.current = true;
    el?.focus();
    extending.current = false;
  }
  function select(next: Selection) {
    setSel(next);
    focusCell(next.focus);
  }

  /** Applies cell values and one undo step; one request, so all or none. */
  function apply(
    changes: { r: number; c: number; value: Value }[],
    inserts: Record<string, Value>[] = [],
    label?: "paste" | "clear" | "fill",
  ) {
    const patch = new Map<string, NonNullable<Body["patch"]>[number]>();
    const step: UndoStep = [];
    for (const { r, c, value } of changes) {
      const row = rows[r];
      const column = columns[c];
      const before = row.values[column.id] ?? null;
      if (JSON.stringify(before) === JSON.stringify(value)) continue;
      const entry = patch.get(row.id) ?? {
        id: row.id,
        version: row.version,
        values: {},
      };
      entry.values[column.id] = value;
      patch.set(row.id, entry);
      step.push({ rowId: row.id, columnId: column.id, before, after: value });
    }
    if (!patch.size && !inserts.length) return;
    const body: Body = {
      ...(patch.size && { patch: [...patch.values()] }),
      ...(inserts.length && { insert: inserts.map((values) => ({ values })) }),
    };
    void run(async () => {
      await send(body, "sheet");
      undo.push(step);
      setTick((n) => n + 1);
      if (label)
        toast(
          inserts.length
            ? t("added", { count: inserts.length })
            : t("updated", { count: step.length }),
          { action: { label: t("undo"), onClick: () => revert("undo") } },
        );
    }, "sheet");
  }
  function revert(direction: "undo" | "redo") {
    const step = direction === "undo" ? undo.undo() : undo.redo();
    setTick((n) => n + 1);
    if (!step) return;
    const current = new Map(getRows().map((row) => [row.id, row]));
    const patch = new Map<string, NonNullable<Body["patch"]>[number]>();
    for (const edit of step) {
      const row = current.get(edit.rowId);
      if (!row) continue;
      const entry = patch.get(row.id) ?? {
        id: row.id,
        version: row.version,
        values: {},
      };
      entry.values[edit.columnId] = (
        direction === "undo" ? edit.before : edit.after
      ) as Value;
      patch.set(row.id, entry);
    }
    if (patch.size)
      void run(
        () => send({ patch: [...patch.values()] }, "sheet-undo"),
        "sheet-undo",
      );
  }

  function copy(cut = false) {
    if (!range) return;
    const grid = [];
    for (let r = range.r0; r <= range.r1; r++) {
      const line = [];
      for (let c = range.c0; c <= range.c1; c++) line.push(text(r, c));
      grid.push(line);
    }
    void navigator.clipboard?.writeText(serializeTsv(grid));
    if (cut) clear();
  }
  function clear() {
    if (!range) return;
    const changes = [];
    for (let r = range.r0; r <= range.r1; r++)
      for (let c = range.c0; c <= range.c1; c++)
        if (writable(r, c)) changes.push({ r, c, value: null });
    apply(changes, [], multi ? "clear" : undefined);
  }
  function paste(data: string) {
    if (!range || readOnly) return;
    const tsv = parseTsv(data.replace(/\r?\n$/, ""));
    if (!tsv.length) return;
    try {
      const changes: { r: number; c: number; value: Value }[] = [];
      const inserts: Record<string, Value>[] = [];
      const one = tsv.length === 1 && tsv[0].length === 1;
      const height = one ? range.r1 - range.r0 + 1 : tsv.length;
      const width = one ? range.c1 - range.c0 + 1 : tsv[0].length;
      let cut = false;
      for (let i = 0; i < height; i++) {
        const r = range.r0 + i;
        const added: Record<string, Value> = {};
        for (let j = 0; j < width; j++) {
          const c = range.c0 + j;
          const cell = (one ? tsv[0][0] : tsv[i][j]) ?? "";
          if (c >= columns.length || columns[c].type === "last_updated")
            continue;
          if (r < rows.length) {
            if (writable(r, c))
              changes.push({ r, c, value: parseTableInput(columns[c], cell) });
          } else if (!hasMore) {
            const value = parseTableInput(columns[c], cell);
            if (value !== null) added[columns[c].id] = value;
          } else cut = true;
        }
        if (r >= rows.length && !hasMore) inserts.push(added);
      }
      if (cut) toast(t("pageLimit"));
      apply(changes, inserts, "paste");
    } catch (error) {
      toast.error(tableError(error, te));
    }
  }
  async function pasteFromClipboard() {
    try {
      paste(await navigator.clipboard.readText());
    } catch {
      toast(t("pasteBlocked"));
    }
  }
  /** Ctrl+D / Ctrl+R: copy the first row or column of the range along it. */
  function fill(axis: "down" | "right") {
    if (!range) return;
    const down = axis === "down";
    const first = down ? range.r0 : range.c0;
    const last = down ? range.r1 : range.c1;
    // One row or column selected: fill from the neighbour before it.
    const from = last === first ? first - 1 : first;
    if (from < 0) return;
    const changes: { r: number; c: number; value: Value }[] = [];
    const lines = down ? range.c1 - range.c0 + 1 : range.r1 - range.r0 + 1;
    for (let line = 0; line < lines; line++)
      for (let n = from + 1; n <= last; n++) {
        const [r, c] = down ? [n, range.c0 + line] : [range.r0 + line, n];
        const source = down ? text(from, c) : text(r, from);
        if (writable(r, c))
          try {
            changes.push({ r, c, value: parseTableInput(columns[c], source) });
          } catch (error) {
            return toast.error(tableError(error, te));
          }
      }
    apply(changes, [], "fill");
  }

  function key(event: React.KeyboardEvent<HTMLElement>) {
    if (!sel || !(event.target as Element).matches?.(GRID_CELL)) return;
    const mod = event.metaKey || event.ctrlKey;
    const k = event.key;
    const handled = () => {
      event.preventDefault();
      event.stopPropagation();
    };
    const filled = (cell: Cell) => text(cell.row, cell.col) !== "";
    if (ARROWS[k] && !event.altKey) {
      handled();
      select(
        move(sel, ARROWS[k], size, {
          extend: event.shiftKey,
          jump: mod,
          filled,
        }),
      );
    } else if (k === "Home" || k === "End") {
      handled();
      const end = k === "End";
      const next = {
        row: mod ? (end ? size.rows - 1 : 0) : sel.focus.row,
        col: end ? size.cols - 1 : 0,
      };
      select(
        event.shiftKey
          ? { anchor: sel.anchor, focus: next }
          : cellSelection(next),
      );
    } else if (k === "PageDown" || k === "PageUp") {
      handled();
      const page = Math.max(
        1,
        Math.floor((grid.current?.parentElement?.clientHeight ?? 640) / 32) - 1,
      );
      const row = Math.max(
        0,
        Math.min(
          size.rows - 1,
          sel.focus.row + (k === "PageDown" ? page : -page),
        ),
      );
      const next = { row, col: sel.focus.col };
      select(
        event.shiftKey
          ? { anchor: sel.anchor, focus: next }
          : cellSelection(next),
      );
    } else if (mod && k.toLowerCase() === "a") {
      handled();
      select({ ...selectAll(size), focus: sel.focus });
    } else if (k === "Escape" && multi) {
      handled();
      select(cellSelection(sel.focus));
    } else if (mod && (k.toLowerCase() === "c" || k.toLowerCase() === "x")) {
      handled();
      copy(k.toLowerCase() === "x");
    } else if (mod && k.toLowerCase() === "z") {
      handled();
      revert(event.shiftKey ? "redo" : "undo");
    } else if (mod && k.toLowerCase() === "y") {
      handled();
      revert("redo");
    } else if (mod && (k.toLowerCase() === "d" || k.toLowerCase() === "r")) {
      handled();
      fill(k.toLowerCase() === "d" ? "down" : "right");
    } else if ((k === "Delete" || k === "Backspace") && !mod && !readOnly) {
      handled();
      clear();
    }
  }

  const stats =
    range && multi
      ? selectionStats(
          Array.from({ length: range.r1 - range.r0 + 1 }, (_, i) =>
            Array.from({ length: range.c1 - range.c0 + 1 }, (_, j) =>
              text(range.r0 + i, range.c0 + j),
            ),
          ).flat(),
        )
      : null;

  useEventListener("window", "mouseup", () => {
    drag.current = false;
  });

  return {
    selection: sel,
    multi,
    stats,
    canUndo: undo.canUndo(),
    canRedo: undo.canRedo(),
    inRange: (r: number, c: number) => !!sel && multi && contains(sel, r, c),
    /** A cell took focus: a plain focus collapses the selection to it. */
    activate: (r: number, c: number) => {
      if (!extending.current) setSel(cellSelection({ row: r, col: c }));
    },
    actions: {
      copy: () => copy(),
      cut: () => copy(true),
      paste: () => void pasteFromClipboard(),
      clear,
      fillDown: () => fill("down"),
      fillRight: () => fill("right"),
      undo: () => revert("undo"),
      redo: () => revert("redo"),
    },
    /** Spread on the element around the grid. */
    props: {
      onKeyDownCapture: key,
      onPasteCapture: (event: React.ClipboardEvent<HTMLElement>) => {
        if (!(event.target as Element).matches?.(GRID_CELL)) return;
        event.preventDefault();
        event.stopPropagation();
        paste(event.clipboardData.getData("text/plain"));
      },
      onMouseDownCapture: (event: React.MouseEvent<HTMLElement>) => {
        if (event.button !== 0) return;
        const cell = cellAt(event.target);
        if (!cell) return;
        if (event.shiftKey && sel) {
          extending.current = true;
          setTimeout(() => {
            extending.current = false;
          });
          setSel({ anchor: sel.anchor, focus: cell });
        } else drag.current = !(event.target as Element).closest(SKIP_DRAG);
      },
      onMouseOver: (event: React.MouseEvent<HTMLElement>) => {
        if (!drag.current || !sel) return;
        const cell = cellAt(event.target);
        if (cell && (cell.row !== sel.focus.row || cell.col !== sel.focus.col))
          setSel({ anchor: sel.anchor, focus: cell });
      },
      onContextMenuCapture: (event: React.MouseEvent<HTMLElement>) => {
        const cell = cellAt(event.target);
        // Off the cells the browser's own menu stays.
        if (!cell) return event.stopPropagation();
        if (cell && !(sel && contains(sel, cell.row, cell.col)))
          select(cellSelection(cell));
      },
      /** Header and row-number clicks select the column or row. */
      onClickCapture: (event: React.MouseEvent<HTMLElement>) => {
        const target = event.target as Element;
        if (target.closest("button,[role=button],[role=menuitem],input"))
          return;
        const head = target.closest<HTMLElement>("th[data-column]");
        const rowHead = target.closest<HTMLElement>("th[data-row]");
        if (head && size.rows) {
          const col = columns.findIndex(
            (column) => column.id === head.dataset.column,
          );
          if (col >= 0)
            select(
              event.shiftKey && sel
                ? {
                    anchor: { row: 0, col: sel.anchor.col },
                    focus: { row: size.rows - 1, col },
                  }
                : selectColumn(col, size),
            );
        } else if (rowHead && size.cols) {
          const row = rows.findIndex((item) => item.id === rowHead.dataset.row);
          if (row >= 0) select(selectRow(row, size));
        }
      },
    },
  };
}
