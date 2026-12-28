import { describe, expect, it } from "vitest";

import { previewSearchHits } from "../page-search";

const rows = [
  { name: "Launch plan", note: "marketing" },
  { name: "Budget", note: "plan for Q3" },
  { name: "Hiring", note: null },
];
const fields = (row: (typeof rows)[number]) => ({
  primary: [row.name],
  secondary: [row.note],
});

describe("previewSearchHits", () => {
  it("returns the same array once the server answered, so memoised lists keep their identity", () => {
    expect(previewSearchHits(rows, "plan", false, fields)).toBe(rows);
    expect(previewSearchHits(rows, "  ", true, fields)).toBe(rows);
  });

  it("narrows loaded rows in their own order while the search is stale", () => {
    expect(
      previewSearchHits(rows, "PLAN", true, fields).map((row) => row.name),
    ).toEqual(["Launch plan", "Budget"]);
  });
});
