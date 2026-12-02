/** A cell selection: where it started (`anchor`) and where it ends (`focus`). */
export interface Cell {
  row: number;
  col: number;
}
export interface Selection {
  anchor: Cell;
  focus: Cell;
}
export interface Size {
  rows: number;
  cols: number;
}
export type Direction = "up" | "down" | "left" | "right";

const clamp = (n: number, max: number) => Math.max(0, Math.min(n, max - 1));

export const cellSelection = (cell: Cell): Selection => ({
  anchor: cell,
  focus: cell,
});

/** Top-left and bottom-right corners, whichever way it was dragged. */
export function bounds({ anchor, focus }: Selection) {
  return {
    r0: Math.min(anchor.row, focus.row),
    r1: Math.max(anchor.row, focus.row),
    c0: Math.min(anchor.col, focus.col),
    c1: Math.max(anchor.col, focus.col),
  };
}

export function contains(selection: Selection, row: number, col: number) {
  const { r0, r1, c0, c1 } = bounds(selection);
  return row >= r0 && row <= r1 && col >= c0 && col <= c1;
}

export const selectAll = ({ rows, cols }: Size): Selection => ({
  anchor: { row: 0, col: 0 },
  focus: { row: rows - 1, col: cols - 1 },
});
export const selectRow = (row: number, { cols }: Size): Selection => ({
  anchor: { row, col: 0 },
  focus: { row, col: cols - 1 },
});
export const selectColumn = (col: number, { rows }: Size): Selection => ({
  anchor: { row: 0, col },
  focus: { row: rows - 1, col },
});

const STEP: Record<Direction, Cell> = {
  up: { row: -1, col: 0 },
  down: { row: 1, col: 0 },
  left: { row: 0, col: -1 },
  right: { row: 0, col: 1 },
};

/**
 * Arrow key. Plain moves the cursor and collapses; `extend` moves the focus
 * edge only. `jump` (Cmd/Ctrl) goes to the edge of the data block: the last
 * filled cell in a run, or the next filled cell after a gap, as in Sheets.
 */
export function move(
  selection: Selection,
  direction: Direction,
  size: Size,
  options: {
    extend?: boolean;
    jump?: boolean;
    filled?: (cell: Cell) => boolean;
  } = {},
): Selection {
  const { extend, jump, filled = () => true } = options;
  const step = STEP[direction];
  const from = selection.focus;
  let next: Cell = {
    row: clamp(from.row + step.row, size.rows),
    col: clamp(from.col + step.col, size.cols),
  };
  if (jump) {
    const inside = (cell: Cell) =>
      cell.row >= 0 &&
      cell.row < size.rows &&
      cell.col >= 0 &&
      cell.col < size.cols;
    const at = (n: number): Cell => ({
      row: from.row + step.row * n,
      col: from.col + step.col * n,
    });
    const first = at(1);
    if (!inside(first)) next = from;
    else {
      // From a filled cell next to a filled one, run to the end of the block;
      // otherwise skip the gap to the next filled cell, or the sheet edge.
      const runs = filled(from) && filled(first);
      let n = 1;
      while (inside(at(n + 1)) && (runs ? filled(at(n + 1)) : !filled(at(n))))
        n++;
      next = at(n);
    }
  }
  return extend
    ? { anchor: selection.anchor, focus: next }
    : cellSelection(next);
}

/** Keeps a selection valid after rows or columns were removed or hidden. */
export function clampSelection(selection: Selection, size: Size): Selection {
  const fit = (cell: Cell): Cell => ({
    row: clamp(cell.row, size.rows),
    col: clamp(cell.col, size.cols),
  });
  return { anchor: fit(selection.anchor), focus: fit(selection.focus) };
}
