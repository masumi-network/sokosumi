import { describe, expect, it } from "vitest";
import {
  tableColumnInputSchema,
  tableColumnWithDefaultInputSchema,
} from "./data-table";
import {
  withColumnDefaults as fillRows,
  tableCount,
} from "./table-value-validation";

const withColumnDefaults = (
  columns: Parameters<typeof fillRows>[0],
  values: Parameters<typeof fillRows>[1][number],
) => fillRows(columns, [values])[0];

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

describe("a default that counts up", () => {
  const invoice = {
    id: "i",
    type: "text",
    defaultValue: { countFrom: "INV-0009" },
  };
  const order = { id: "o", type: "number", defaultValue: { countFrom: "1" } };
  it("numbers new rows from its first value", () =>
    expect(fillRows([invoice, order], [{}, {}])).toEqual([
      { i: "INV-0009", o: 1 },
      { i: "INV-0010", o: 2 },
    ]));
  it("continues after the highest number, never below the first", () => {
    expect(fillRows([invoice], [{}], new Map([["i", 41]]))).toEqual([
      { i: "INV-0042" },
    ]);
    expect(fillRows([invoice], [{}], new Map([["i", 2]]))).toEqual([
      { i: "INV-0009" },
    ]);
  });
  it("keeps values and blanks a writer sent, and does not repeat them", () =>
    expect(
      fillRows(
        [invoice],
        [{}, { i: "INV-0050" }, { i: null }, { i: "Draft 99" }, {}],
      ).map((row) => row.i),
    ).toEqual(["INV-0051", "INV-0050", null, "Draft 99", "INV-0052"]));
  it("grows past its zeros", () =>
    expect(fillRows([invoice], [{}], new Map([["i", 9999]]))[0].i).toBe(
      "INV-10000",
    ));
  it("refuses to count past 15 digits instead of repeating a number", () => {
    const highest = (number: number) => new Map([["i", number]]);
    expect(fillRows([invoice], [{}], highest(999_999_999_999_998))).toEqual([
      { i: "INV-999999999999999" },
    ]);
    expect(() =>
      fillRows([invoice], [{}], highest(999_999_999_999_999)),
    ).toThrow("cannot count past 999999999999999");
    expect(
      fillRows([invoice], [{ i: "Draft" }], highest(999_999_999_999_999)),
    ).toEqual([{ i: "Draft" }]);
  });
  it.each([
    ["text", "INV", false],
    ["text", "", false],
    ["text", "2026-001", true],
    ["text", "1234567890", false],
    ["number", "INV-1", false],
    ["number", "1.5", false],
    ["number", "100", true],
    ["date", "2026-01-01", false],
  ])("a %s column counting from %j: %s", (type, countFrom, counts) =>
    expect(tableCount({ type, defaultValue: { countFrom } }) !== null).toBe(
      counts,
    ),
  );
});

describe("column default in the column schema", () => {
  const column = { name: "Status", type: "text" as const };
  it("is optional, so a writer that leaves it out keeps the stored one", () =>
    expect(
      tableColumnWithDefaultInputSchema.parse(column).defaultValue,
    ).toBeUndefined());
  it("accepts null to clear it", () =>
    expect(
      tableColumnWithDefaultInputSchema.parse({ ...column, defaultValue: null })
        .defaultValue,
    ).toBeNull());
  it("is dropped by the schema Soko Bot writes use", () =>
    expect(
      tableColumnInputSchema.parse({ ...column, defaultValue: "New" }),
    ).not.toHaveProperty("defaultValue"));
});
