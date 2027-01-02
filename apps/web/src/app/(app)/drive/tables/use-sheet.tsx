"use client";
import type { TableColumn, TableRow } from "@sokosumi/core-client";
import { validateTableValues } from "@sokosumi/utils";
import { useTranslations } from "next-intl";
import { type RefObject, useRef, useState } from "react";
import { toast } from "sonner";
import { useEventListener } from "@/hooks/effects/use-event-listener";
import { chunkBody, MAX_BATCH } from "./sheet-batch";
import { parseTsv, serializeTsv } from "./sheet-clipboard";
import { detectColumnType } from "./sheet-columns";
import { fillSeries } from "./sheet-fill";
import { type Geometry, revealScroll } from "./sheet-layout";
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
export type SheetBody = {
  insert?: { id?: string; values: Record<string, Value> }[];
  patch?: {
    id: string;
    version: number;
    values?: Record<string, Value>;
    archived?: boolean;
    afterRowId?: string | null;
  }[];
};
type Patch = NonNullable<SheetBody["patch"]>[number];
type Change = { r: number; c: number; value: Value };

const ARROWS: Record<string, Direction> = {
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
};
/** Types where a typed key replaces the value. */
const TYPES_TO_REPLACE = new Set<TableColumn["type"]>([
  "text",
  "long_text",
  "number",
  "url",
  "email",
  "date",
  "multiple_select",
]);

/**
 * The spreadsheet layer: range selection, the keys Sheets has for it, in-cell
 * editing, clipboard in TSV, fill and a session undo. The grid root holds focus
 * (cells are not focusable, so virtualised rows can come and go); this hook
 * reads the loaded rows and writes through `send`.
 */
export function useSheet({
  rows,
  columns,
  storedColumnIds,
  readOnly,
  canMoveRows,
  hasMore,
  getRows,
  run,
  send,
  addColumns,
  applied,
  scroller,
  geometry,
}: {
  rows: TableRow[];
  columns: TableColumn[];
  /** The columns a copied row keeps: all that store a value, also those a view hides, but none that counts up. */
  storedColumnIds: string[];
  readOnly: boolean;
  /** Rows have their own order (no sort or filter), so they can be moved. */
  canMoveRows: boolean;
  /** More rows exist beyond those loaded, so a paste cannot add rows here. */
  hasMore: boolean;
  getRows: () => TableRow[];
  run: (action: () => Promise<unknown>, slot?: string) => Promise<void>;
  send: (body: SheetBody, slot: string) => Promise<TableRow[]>;
  /** Adds columns to the table (ids chosen here) before values land in them. */
  addColumns: (
    columns: Pick<TableColumn, "id" | "name" | "type">[],
  ) => Promise<void>;
  /** Rows the server returned, and the values a write shows at once. */
  applied: (rows: TableRow[], optimistic?: Map<string, Patch>) => void;
  /** The grid's scroll box (it holds focus) and its current geometry. */
  scroller: RefObject<HTMLElement | null>;
  geometry: () => Geometry;
}) {
  const t = useTranslations("App.Tables.sheet");
  const te = useTranslations("App.Tables");
  const [raw, setSel] = useState<Selection | null>(null);
  const [edit, setEdit] = useState<{ text: string } | null>(null);
  const [undo] = useState(createUndoStack);
  const [, setTick] = useState(0);
  const drag = useRef<"range" | "fill" | null>(null);
  // Rows the server last returned, so an archived row can still be restored.
  const known = useRef(new Map<string, TableRow>());
  const remember = (saved: TableRow[]) => {
    for (const row of saved) known.current.set(row.id, row);
    return saved;
  };
  const [fill, setFill] = useState<Selection | null>(null);
  const size = { rows: rows.length, cols: columns.length };
  const sel =
    size.rows && size.cols
      ? clampSelection(raw ?? cellSelection({ row: 0, col: 0 }), size)
      : null;
  const range = sel && bounds(sel);
  const multi = !!range && (range.r0 !== range.r1 || range.c0 !== range.c1);

  const text = (r: number, c: number) =>
    tableValueText(rows[r]?.values[columns[c]?.id]);
  const writable = (r: number, c: number) =>
    !readOnly && columns[c]?.type !== "last_updated" && !rows[r]?.archivedAt;
  const bump = () => setTick((n) => n + 1);
  /** Moves the selection and scrolls its cursor into view. */
  function select(next: Selection) {
    setSel(next);
    const el = scroller.current;
    if (!el) return;
    const to = revealScroll(
      next.focus,
      {
        scrollTop: el.scrollTop,
        scrollLeft: el.scrollLeft,
        width: el.clientWidth,
        height: el.clientHeight,
      },
      geometry(),
    );
    if (to.top !== undefined) el.scrollTop = to.top;
    if (to.left !== undefined) el.scrollLeft = to.left;
  }
  const refocus = () => scroller.current?.focus({ preventScroll: true });

  /** Runs one request, shows the values at once, and keeps one undo step. */
  function write(
    body: SheetBody,
    step: UndoStep,
    optimistic: Map<string, Patch>,
    label?: string,
    slot = "sheet",
    before?: () => Promise<void>,
  ) {
    applied([], optimistic);
    void run(async () => {
      try {
        await before?.();
        for (const part of chunkBody(body))
          applied(remember(await send(part, slot)));
      } catch (error) {
        applied([]); // drop the preview: refetch puts the saved values back
        throw error;
      }
      undo.push(step);
      bump();
      // The toast undoes this write only while it is still the newest step.
      if (label)
        toast(label, {
          action: {
            label: t("undo"),
            onClick: () => undo.last() === step && revert("undo"),
          },
        });
    }, slot);
  }

  /** Applies cell values; one request, so all or none. False when nothing changed. */
  function apply(
    changes: Change[],
    inserts: Record<string, Value>[] = [],
    label?: string,
    cols: TableColumn[] = columns,
    before?: () => Promise<void>,
  ) {
    const patch = new Map<string, Patch>();
    const step: UndoStep = [];
    for (const { r, c, value } of changes) {
      const row = rows[r];
      const column = cols[c];
      const was = row.values[column.id] ?? null;
      if (JSON.stringify(was) === JSON.stringify(value)) continue;
      const entry = patch.get(row.id) ?? {
        id: row.id,
        version: row.version,
        values: {},
      };
      (entry.values as Record<string, Value>)[column.id] = value;
      patch.set(row.id, entry);
      step.push({
        rowId: row.id,
        columnId: column.id,
        before: was,
        after: value,
      });
    }
    const ids = inserts.map(() => crypto.randomUUID());
    for (const id of ids)
      step.push({ rowId: id, columnId: null, before: true, after: false });
    if (!patch.size && !inserts.length) return false;
    write(
      {
        ...(patch.size && { patch: [...patch.values()] }),
        ...(inserts.length && {
          insert: inserts.map((values, i) => ({ id: ids[i], values })),
        }),
      },
      step,
      patch,
      label,
      "sheet",
      before,
    );
    return true;
  }

  function revert(direction: "undo" | "redo") {
    const step = direction === "undo" ? undo.undo() : undo.redo();
    bump();
    if (!step) return;
    const current = new Map([
      ...known.current,
      ...getRows().map((row) => [row.id, row] as const),
    ]);
    const patch = new Map<string, Patch>();
    for (const edit of step) {
      const row = current.get(edit.rowId);
      if (!row) continue;
      const entry = patch.get(row.id) ?? { id: row.id, version: row.version };
      const to = direction === "undo" ? edit.before : edit.after;
      if (edit.columnId === null) entry.archived = to === true;
      else entry.values = { ...entry.values, [edit.columnId]: to as Value };
      patch.set(row.id, entry);
    }
    if (!patch.size) return;
    toast(t(direction === "undo" ? "undid" : "redid"));
    applied([], patch);
    void run(async () => {
      try {
        for (const part of chunkBody({ patch: [...patch.values()] }))
          applied(remember(await send(part, "sheet-undo")));
      } catch (error) {
        applied([]);
        throw error;
      }
    }, "sheet-undo");
  }

  function selectedText() {
    if (!range) return "";
    const lines: string[][] = [];
    for (let r = range.r0; r <= range.r1; r++) {
      const line: string[] = [];
      for (let c = range.c0; c <= range.c1; c++) line.push(text(r, c));
      lines.push(line);
    }
    return serializeTsv(lines);
  }
  function copy(cut = false) {
    void navigator.clipboard?.writeText(selectedText());
    if (cut) clear();
  }
  function clear() {
    if (!range) return;
    const changes: Change[] = [];
    for (let r = range.r0; r <= range.r1; r++)
      for (let c = range.c0; c <= range.c1; c++)
        if (writable(r, c)) changes.push({ r, c, value: null });
    apply(changes, [], multi ? t("cleared") : undefined);
  }

  function paste(data: string) {
    // An empty table pastes from its first cell.
    const at = range ?? { r0: 0, r1: 0, c0: 0, c1: 0 };
    if (readOnly) return;
    const tsv = parseTsv(data.replace(/\r?\n$/, ""));
    if (!tsv.length) return;
    try {
      const one = tsv.length === 1 && tsv[0].length === 1;
      const height = one ? at.r1 - at.r0 + 1 : tsv.length;
      // One request, so History, Undo and a retry each see the whole paste.
      if (height > MAX_BATCH) {
        toast(t("pasteTooBig", { count: MAX_BATCH }));
        return;
      }
      const width = one ? at.c1 - at.c0 + 1 : tsv[0].length;
      // Pasting wider than the table adds columns, typed from what was pasted.
      const fresh: TableColumn[] = [];
      for (let c = columns.length; c < at.c0 + width; c++) {
        const values = tsv.map((line) => line[c - at.c0] ?? "");
        fresh.push({
          id: crypto.randomUUID(),
          name: t("newColumnNumber", { number: c + 1 }),
          type: detectColumnType(values),
        } as TableColumn);
      }
      const cols = [...columns, ...fresh];
      const changes: Change[] = [];
      const inserts: Record<string, Value>[] = [];
      let cut = false;
      let skipped = 0;
      // A value that doesn't fit its column, or that Core would refuse, is
      // left out, never guessed.
      const parse = (c: number, cell: string) => {
        try {
          const value = parseTableInput(cols[c], cell);
          const column = {
            ...cols[c],
            options: cols[c].options ?? [],
            description: "",
          };
          validateTableValues([column], { [column.id]: value }, {});
          return { value };
        } catch {
          skipped++;
          return null;
        }
      };
      for (let i = 0; i < height; i++) {
        const r = at.r0 + i;
        const added: Record<string, Value> = {};
        for (let j = 0; j < width; j++) {
          const c = at.c0 + j;
          const cell = (one ? tsv[0][0] : tsv[i][j]) ?? "";
          if (cols[c].type === "last_updated") continue;
          if (r < rows.length) {
            const parsed = writable(r, c) && parse(c, cell);
            if (parsed) changes.push({ r, c, value: parsed.value });
          } else if (!hasMore) {
            const value = parse(c, cell)?.value;
            if (value != null) added[cols[c].id] = value;
          } else cut = true;
        }
        if (r >= rows.length && !hasMore) inserts.push(added);
      }
      if (cut) toast(t("pageLimit"));
      const done = inserts.length
        ? t("added", { count: inserts.length })
        : t("updated", { count: changes.length });
      // One toast, so what was left out sits next to Undo, not behind it.
      const left = skipped ? t("pasteSkipped", { count: skipped }) : "";
      const wrote = apply(
        changes,
        inserts,
        left ? `${done}. ${left}` : done,
        cols,
        fresh.length ? () => addColumns(fresh) : undefined,
      );
      // Nothing else changed, so no toast with Undo carries the note.
      if (!wrote && left) toast(left);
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
  function fillAxis(axis: "down" | "right") {
    if (!range) return;
    const down = axis === "down";
    const first = down ? range.r0 : range.c0;
    const last = down ? range.r1 : range.c1;
    // One row or column selected: fill from the neighbour before it.
    const from = last === first ? first - 1 : first;
    if (from < 0) return;
    const changes: Change[] = [];
    const lines = down ? range.c1 - range.c0 + 1 : range.r1 - range.r0 + 1;
    try {
      for (let line = 0; line < lines; line++)
        for (let n = from + 1; n <= last; n++) {
          const [r, c] = down ? [n, range.c0 + line] : [range.r0 + line, n];
          if (writable(r, c))
            changes.push({
              r,
              c,
              value: parseTableInput(
                columns[c],
                down ? text(from, c) : text(r, from),
              ),
            });
        }
    } catch (error) {
      return toast.error(tableError(error, te));
    }
    apply(changes, [], t("updated", { count: changes.length }));
  }

  /** Rows of the range leave the grid (archived), and come back with undo. */
  function deleteRows() {
    if (!range || readOnly) return;
    const patch = new Map<string, Patch>();
    const step: UndoStep = [];
    for (let r = range.r0; r <= range.r1; r++) {
      const row = rows[r];
      if (!row || row.archivedAt) continue;
      patch.set(row.id, { id: row.id, version: row.version, archived: true });
      step.push({ rowId: row.id, columnId: null, before: false, after: true });
    }
    if (!patch.size) return;
    write(
      { patch: [...patch.values()] },
      step,
      patch,
      t("rowsDeleted", { count: patch.size }),
      "sheet-rows",
    );
  }
  /** Moves the selected rows one place up or down, as one request. */
  function moveRows(direction: "up" | "down") {
    if (!range || readOnly || !canMoveRows) return;
    const { r0, r1 } = range;
    const after =
      direction === "up" ? (rows[r0 - 2]?.id ?? null) : rows[r1 + 1]?.id;
    if ((direction === "up" && r0 === 0) || after === undefined) return;
    const ids = rows.slice(r0, r1 + 1);
    void run(async () => {
      let anchor: string | null = after;
      const patch = ids.map((row) => {
        const entry = { id: row.id, version: row.version, afterRowId: anchor };
        anchor = row.id;
        return entry;
      });
      for (const part of chunkBody({ patch }))
        applied(await send(part, "sheet-move"));
      const shift = direction === "up" ? -1 : 1;
      select({
        anchor: { ...sel!.anchor, row: sel!.anchor.row + shift },
        focus: { ...sel!.focus, row: sel!.focus.row + shift },
      });
    }, "sheet-move");
  }
  /**
   * A row above or below the cursor row, or at the end: blank, or holding
   * `values`. A `label` toasts with Undo.
   */
  function insertRow(
    where: "above" | "below" | "end",
    values: Record<string, Value> = {},
    label?: string,
  ) {
    if (readOnly) return;
    const at = sel?.focus.row ?? rows.length - 1;
    const id = crypto.randomUUID();
    // Only the control that asked (New row) hands focus back to the grid.
    const from = document.activeElement;
    const prior =
      where === "end"
        ? rows[rows.length - 1]
        : where === "above"
          ? rows[at - 1]
          : rows[at];
    void run(async () => {
      const [row] = await send({ insert: [{ id, values }] }, "sheet-insert");
      // The new row lands last; a second write puts it where it was asked.
      const placed =
        where !== "end" && row
          ? await send(
              {
                patch: [
                  {
                    id,
                    version: row.version,
                    afterRowId: prior?.id ?? null,
                  },
                ],
              },
              "sheet-insert-move",
            )
          : [row];
      // Remembered, so Undo finds the row before the refetch lists it. Only
      // a row added last is shown at once; a placed one waits for the read.
      const saved = remember(placed.filter(Boolean));
      if (where === "end") applied(saved);
      const step = [{ rowId: id, columnId: null, before: true, after: false }];
      undo.push(step);
      bump();
      const index =
        where === "end" ? rows.length : where === "above" ? at : at + 1;
      select(cellSelection({ row: index, col: sel?.focus.col ?? 0 }));
      // So Ctrl+V after New row pastes into the new row, unless the person
      // has moved on while it was saved.
      if (document.activeElement === from) refocus();
      // The toast undoes this row only while it is still the newest step.
      if (label)
        toast(label, {
          action: {
            label: t("undo"),
            onClick: () => undo.last() === step && revert("undo"),
          },
        });
    }, "sheet-insert");
  }
  /**
   * A copy of the cursor row as the table's last row, hidden columns
   * included. One write: an append cannot be left half placed.
   */
  function duplicateRow() {
    const row = sel && rows[sel.focus.row];
    if (readOnly || !row || row.archivedAt) return;
    const values = Object.fromEntries(
      storedColumnIds.flatMap((id) =>
        id in row.values ? [[id, row.values[id]]] : [],
      ),
    );
    insertRow("end", values, t("rowDuplicated"));
  }

  function startEdit(initial?: string) {
    if (!sel || !writable(sel.focus.row, sel.focus.col)) return;
    const { row, col } = sel.focus;
    const column = columns[col];
    if (column.type === "checkbox") return toggle(row, col);
    setEdit({ text: initial ?? text(row, col) });
  }
  function toggle(r: number, c: number) {
    if (!writable(r, c)) return;
    apply([{ r, c, value: rows[r].values[columns[c].id] !== true }]);
  }
  /** Saves the editor and moves; an invalid value keeps it open. */
  function commitEdit(go?: Direction, override?: string, keepFocus = false) {
    if (!edit || !sel) return;
    const { row, col } = sel.focus;
    try {
      const value = parseTableInput(columns[col], override ?? edit.text);
      setEdit(null);
      if (!keepFocus) refocus();
      apply([{ r: row, c: col, value }]);
    } catch (error) {
      toast.error(tableError(error, te));
      return;
    }
    if (go) select(move(sel, go, size));
  }
  function cancelEdit(keepFocus = false) {
    setEdit(null);
    if (!keepFocus) refocus();
  }

  function key(event: React.KeyboardEvent<HTMLElement>) {
    if (!sel || edit || event.target !== event.currentTarget) return;
    const mod = event.metaKey || event.ctrlKey;
    const k = event.key;
    const lower = k.toLowerCase();
    const handled = () => {
      event.preventDefault();
      event.stopPropagation();
    };
    const filled = (cell: Cell) => text(cell.row, cell.col) !== "";
    if (event.altKey && (k === "ArrowUp" || k === "ArrowDown")) {
      handled();
      moveRows(k === "ArrowUp" ? "up" : "down");
    } else if (ARROWS[k] && !event.altKey) {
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
        Math.floor(
          (event.currentTarget.clientHeight - 32) / geometry().rowHeight,
        ) - 1,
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
    } else if (mod && lower === "a") {
      handled();
      setSel(selectAll(size));
    } else if (k === "Escape") {
      if (multi) {
        handled();
        select(cellSelection(sel.focus));
      }
    } else if (mod && (lower === "c" || lower === "x")) {
      handled();
      copy(lower === "x");
    } else if (mod && lower === "z") {
      handled();
      revert(event.shiftKey ? "redo" : "undo");
    } else if (mod && lower === "y") {
      handled();
      revert("redo");
    } else if (event.altKey && event.shiftKey && event.code === "KeyD") {
      handled();
      duplicateRow();
    } else if (mod && (lower === "d" || lower === "r")) {
      handled();
      fillAxis(lower === "d" ? "down" : "right");
    } else if ((k === "Delete" || k === "Backspace") && !mod && !readOnly) {
      handled();
      clear();
    } else if (k === "Enter" || k === "F2") {
      handled();
      startEdit();
    } else if (k === "Tab") {
      handled();
      select(move(sel, event.shiftKey ? "left" : "right", size));
    } else if (k === " " && columns[sel.focus.col]?.type === "checkbox") {
      handled();
      toggle(sel.focus.row, sel.focus.col);
    } else if (k.length === 1 && !mod && !event.altKey) {
      handled();
      const column = columns[sel.focus.col];
      startEdit(TYPES_TO_REPLACE.has(column.type) ? k : undefined);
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

  /** The cell under a point, for drag selection across virtualised rows. */
  function cellFromPoint(x: number, y: number): Cell | null {
    const el = document
      .elementFromPoint(x, y)
      ?.closest<HTMLElement>("[data-r][data-c]");
    return el ? { row: +(el.dataset.r ?? 0), col: +(el.dataset.c ?? 0) } : null;
  }
  useEventListener("window", "mousemove", (event) => {
    if (!drag.current || !sel) return;
    const cell = cellFromPoint(event.clientX, event.clientY);
    if (!cell) return;
    if (drag.current === "range") {
      if (cell.row !== sel.focus.row || cell.col !== sel.focus.col)
        setSel({ anchor: sel.anchor, focus: cell });
    } else setFill({ anchor: sel.anchor, focus: cell });
  });
  useEventListener("window", "mouseup", () => {
    if (drag.current === "fill") finishFill();
    drag.current = null;
    setFill(null);
  });
  /** Dragging the corner handle fills downwards or rightwards from the range. */
  function finishFill() {
    if (!range || !fill) return;
    const f = bounds(fill);
    const down = f.r1 > range.r1;
    const right = f.c1 > range.c1;
    if (!down && !right) return;
    const changes: Change[] = [];
    try {
      if (down) {
        for (let c = range.c0; c <= range.c1; c++) {
          const source = Array.from(
            { length: range.r1 - range.r0 + 1 },
            (_, i) => text(range.r0 + i, c),
          );
          const next = fillSeries(source, f.r1 - range.r1);
          next.forEach((value, i) => {
            const r = range.r1 + 1 + i;
            if (r < rows.length && writable(r, c))
              changes.push({
                r,
                c,
                value: parseTableInput(columns[c], value),
              });
          });
        }
      } else {
        for (let r = range.r0; r <= range.r1; r++) {
          const source = Array.from(
            { length: range.c1 - range.c0 + 1 },
            (_, i) => text(r, range.c0 + i),
          );
          fillSeries(source, f.c1 - range.c1).forEach((value, i) => {
            const c = range.c1 + 1 + i;
            if (c < columns.length && writable(r, c))
              changes.push({
                r,
                c,
                value: parseTableInput(columns[c], value),
              });
          });
        }
      }
    } catch (error) {
      return void toast.error(tableError(error, te));
    }
    apply(changes, [], t("updated", { count: changes.length }));
    setSel({
      anchor: range ? { row: range.r0, col: range.c0 } : sel!.anchor,
      focus: {
        row: down ? f.r1 : range.r1,
        col: right ? f.c1 : range.c1,
      },
    });
  }

  return {
    selection: sel,
    range,
    multi,
    stats,
    edit,
    setEdit,
    fill,
    canUndo: undo.canUndo(),
    canRedo: undo.canRedo(),
    inRange: (r: number, c: number) => !!sel && multi && contains(sel, r, c),
    inFill: (r: number, c: number) =>
      !!fill &&
      !!range &&
      contains(fill, r, c) &&
      !contains(
        {
          anchor: { row: range.r0, col: range.c0 },
          focus: { row: range.r1, col: range.c1 },
        },
        r,
        c,
      ),
    startEdit,
    commitEdit,
    cancelEdit,
    select,
    actions: {
      copy: () => copy(),
      cut: () => copy(true),
      paste: () => void pasteFromClipboard(),
      clear,
      fillDown: () => fillAxis("down"),
      fillRight: () => fillAxis("right"),
      undo: () => revert("undo"),
      redo: () => revert("redo"),
      deleteRows,
      insertRow,
      duplicateRow,
      moveRows,
    },
    /** Spread on the focusable grid root. */
    props: {
      onKeyDown: key,
      onPaste: (event: React.ClipboardEvent<HTMLElement>) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        paste(event.clipboardData.getData("text/plain"));
      },
      onMouseDown: (event: React.MouseEvent<HTMLElement>) => {
        if (event.button !== 0) return;
        const target = event.target as HTMLElement;
        if (
          target.closest(
            "input,textarea,select,button,[role=menu],[data-resize]",
          )
        )
          return;
        if (target.closest("[data-fh]")) {
          drag.current = "fill";
          event.preventDefault();
          return;
        }
        const head = target.closest<HTMLElement>("[data-h]");
        const rowHead = target.closest<HTMLElement>("[data-rn]");
        const cellEl = target.closest<HTMLElement>("[data-r][data-c]");
        if (head && size.rows) {
          const col = +(head.dataset.h ?? 0);
          setSel(
            event.shiftKey && sel
              ? {
                  anchor: { row: 0, col: sel.anchor.col },
                  focus: { row: size.rows - 1, col },
                }
              : selectColumn(col, size),
          );
        } else if (rowHead && size.cols) {
          const row = +(rowHead.dataset.rn ?? 0);
          setSel(
            event.shiftKey && sel
              ? {
                  anchor: { row: sel.anchor.row, col: 0 },
                  focus: { row, col: size.cols - 1 },
                }
              : selectRow(row, size),
          );
        } else if (cellEl) {
          const cell = {
            row: +(cellEl.dataset.r ?? 0),
            col: +(cellEl.dataset.c ?? 0),
          };
          if (target.closest("[data-chk]")) {
            setSel(cellSelection(cell));
            toggle(cell.row, cell.col);
            return;
          }
          setSel(
            event.shiftKey && sel
              ? { anchor: sel.anchor, focus: cell }
              : cellSelection(cell),
          );
          drag.current = "range";
        }
      },
      onDoubleClick: (event: React.MouseEvent<HTMLElement>) => {
        if ((event.target as HTMLElement).closest("[data-r][data-c]"))
          startEdit();
      },
      onContextMenu: (event: React.MouseEvent<HTMLElement>) => {
        const el = (event.target as HTMLElement).closest<HTMLElement>(
          "[data-r][data-c]",
        );
        const rowHead = (event.target as HTMLElement).closest<HTMLElement>(
          "[data-rn]",
        );
        if (rowHead && size.cols) {
          const row = +(rowHead.dataset.rn ?? 0);
          if (!(range && row >= range.r0 && row <= range.r1))
            setSel(selectRow(row, size));
          return;
        }
        // The menu key on the focused grid opens the menu for the cursor
        // cell; off the cells otherwise the browser's own menu stays.
        if (!el) {
          if (event.target !== event.currentTarget) event.stopPropagation();
          return;
        }
        const cell = { row: +(el.dataset.r ?? 0), col: +(el.dataset.c ?? 0) };
        if (!(sel && contains(sel, cell.row, cell.col)))
          setSel(cellSelection(cell));
      },
    },
  };
}
