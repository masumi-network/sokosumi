import { describe, expect, it } from "vitest";
import {
  bounds,
  cellSelection,
  contains,
  move,
  selectAll,
  selectColumn,
  selectRow,
} from "./sheet-selection";

const size = { rows: 5, cols: 4 };
const at = (row: number, col: number) => cellSelection({ row, col });

describe("sheet selection", () => {
  it("bounds a range dragged backwards", () => {
    const s = { anchor: { row: 3, col: 2 }, focus: { row: 1, col: 0 } };
    expect(bounds(s)).toEqual({ r0: 1, r1: 3, c0: 0, c1: 2 });
    expect(contains(s, 2, 1)).toBe(true);
    expect(contains(s, 4, 1)).toBe(false);
  });
  it("selects all, a row and a column", () => {
    expect(bounds(selectAll(size))).toEqual({ r0: 0, r1: 4, c0: 0, c1: 3 });
    expect(bounds(selectRow(2, size))).toEqual({ r0: 2, r1: 2, c0: 0, c1: 3 });
    expect(bounds(selectColumn(1, size))).toEqual({
      r0: 0,
      r1: 4,
      c0: 1,
      c1: 1,
    });
  });
  it("moves, clamps and extends", () => {
    expect(move(at(0, 0), "up", size)).toEqual(at(0, 0));
    expect(move(at(0, 0), "down", size)).toEqual(at(1, 0));
    const ext = move(at(1, 1), "right", size, { extend: true });
    expect(ext.anchor).toEqual({ row: 1, col: 1 });
    expect(ext.focus).toEqual({ row: 1, col: 2 });
  });
  it("jumps to the edge of a data block, then across a gap", () => {
    const col = [true, true, true, false, false]; // rows 0-2 filled
    const filled = ({ row }: { row: number }) => col[row];
    expect(move(at(0, 0), "down", size, { jump: true, filled }).focus.row).toBe(
      2,
    );
    expect(move(at(2, 0), "down", size, { jump: true, filled }).focus.row).toBe(
      4,
    );
    expect(move(at(4, 0), "up", size, { jump: true, filled }).focus.row).toBe(
      2,
    );
    expect(move(at(0, 0), "left", size, { jump: true }).focus).toEqual({
      row: 0,
      col: 0,
    });
  });
});
