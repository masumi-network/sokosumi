import { describe, expect, it } from "vitest";
import { tableColumnInputSchema } from "./data-table";
import { withColumnDefaults } from "./table-value-validation";

const status = { id: "s", defaultValue: "New" };
const done = { id: "d", defaultValue: false };
const notes = { id: "n", defaultValue: null };

describe("withColumnDefaults", () => {
  it("fills a column the new row leaves out", () =>
    expect(withColumnDefaults([status, done, notes], {})).toEqual({
      s: "New",
      d: false,
    }));
  it("keeps what the writer sent, an explicit blank included", () =>
    expect(
      withColumnDefaults([status, done], { s: null, d: true, x: "kept" }),
    ).toEqual({ s: null, d: true, x: "kept" }));
  it("does nothing for columns without a default", () =>
    expect(withColumnDefaults([notes, { id: "w" }], { n: "a" })).toEqual({
      n: "a",
    }));
});

describe("column default in the column schema", () => {
  const column = { name: "Status", type: "text" as const };
  it("is optional, so a writer that leaves it out keeps the stored one", () =>
    expect(tableColumnInputSchema.parse(column).defaultValue).toBeUndefined());
  it("accepts null to clear it", () =>
    expect(
      tableColumnInputSchema.parse({ ...column, defaultValue: null })
        .defaultValue,
    ).toBeNull());
});
