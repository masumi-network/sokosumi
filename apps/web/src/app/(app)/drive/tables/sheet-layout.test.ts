import { describe, expect, it } from "vitest";
import { columnOffsets, revealScroll } from "./sheet-layout";

const geo = { rowHeight: 32, widths: [200, 100, 100, 100], frozen: 1 };
const view = { scrollTop: 0, scrollLeft: 0, width: 400, height: 232 }; // 200 of rows under the header

describe("sheet layout", () => {
  it("offsets columns after the gutter", () => {
    expect(columnOffsets([200, 100])).toEqual([44, 244]);
  });
  it("leaves a visible cell alone", () => {
    expect(revealScroll({ row: 2, col: 0 }, view, geo)).toEqual({});
  });
  it("scrolls down to a row below the view, and back up to one above it", () => {
    expect(revealScroll({ row: 10, col: 0 }, view, geo)).toEqual({
      top: 10 * 32 + 32 - 200,
    });
    expect(
      revealScroll({ row: 1, col: 0 }, { ...view, scrollTop: 300 }, geo),
    ).toEqual({ top: 32 });
  });
  it("scrolls right to a column past the edge, ignoring frozen ones", () => {
    expect(revealScroll({ row: 0, col: 3 }, view, geo)).toEqual({
      left: 144,
    });
    expect(
      revealScroll({ row: 0, col: 0 }, { ...view, scrollLeft: 100 }, geo),
    ).toEqual({});
  });
});
