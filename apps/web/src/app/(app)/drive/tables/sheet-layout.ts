/** Width of the row-number gutter and height of the header row, in px. */
export const GUTTER = 44;
export const HEAD = 32;

/** Left edge of each column, after the gutter. */
export const columnOffsets = (widths: number[]) =>
  widths.map((_, i) => widths.slice(0, i).reduce((sum, w) => sum + w, GUTTER));

export interface Geometry {
  rowHeight: number;
  widths: number[];
  /** How many leading columns stick. */
  frozen: number;
}

/**
 * The scroll position that brings a cell into view, or none for an axis where
 * it already is. Sticky header, gutter and frozen columns count as covered.
 */
export function revealScroll(
  cell: { row: number; col: number },
  view: {
    scrollTop: number;
    scrollLeft: number;
    width: number;
    height: number;
  },
  { rowHeight, widths, frozen }: Geometry,
): { top?: number; left?: number } {
  const out: { top?: number; left?: number } = {};
  const top = cell.row * rowHeight;
  if (top < view.scrollTop) out.top = top;
  else if (top + rowHeight > view.scrollTop + view.height - HEAD)
    out.top = top + rowHeight - (view.height - HEAD);
  if (cell.col >= frozen) {
    const offsets = columnOffsets(widths);
    const covered = offsets[frozen] ?? GUTTER;
    const left = offsets[cell.col] - covered;
    const right = offsets[cell.col] + widths[cell.col];
    if (left < view.scrollLeft) out.left = left;
    else if (right > view.scrollLeft + view.width)
      out.left = right - view.width;
  }
  return out;
}
