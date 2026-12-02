import { expect, it } from "vitest";
import { selectionStats } from "./sheet-stats";

it("sums numbers and skips text and blanks", () => {
  expect(selectionStats(["1", "2", "x", "", "6"])).toEqual({
    count: 3,
    sum: 9,
    average: 3,
    min: 1,
    max: 6,
  });
  expect(selectionStats(["a", ""])).toBeNull();
});
