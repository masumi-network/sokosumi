import { describe, expect, it } from "vitest";
import { pastedTable } from "./paste-table";

const SHEET =
  "<google-sheets-html-origin><table><tbody><tr><td>x</td></tr></tbody></table>";
const WITH_TH = "<table><thead><tr><th>Name</th></tr></thead></table>";

describe("pastedTable", () => {
  it("makes the first row the header when it is all text", () => {
    expect(
      pastedTable("Name\tCity\nAda\tLondon\nGrace\tNew York\n", SHEET),
    ).toBe(
      "| Name | City |\n| --- | --- |\n| Ada | London |\n| Grace | New York |\n\n",
    );
  });

  it("keeps a numeric first row as data under an empty header", () => {
    expect(pastedTable("2024\t120\n2025\t$1,400.50", SHEET)).toBe(
      "|  |  |\n| --- | --- |\n| 2024 | 120 |\n| 2025 | $1,400.50 |\n\n",
    );
  });

  it("keeps a first row with an empty cell as data", () => {
    expect(pastedTable("Ada\t\nGrace\t36", SHEET)).toMatch(/^\| {2}\| {2}\|\n/);
  });

  it("keeps a first row with a date as data", () => {
    expect(pastedTable("Ada\t2025-01-31\nGrace\t31/12/2024", SHEET)).toMatch(
      /^\| {2}\| {2}\|\n/,
    );
  });

  it("uses the header the HTML marks, even when it is a number", () => {
    expect(pastedTable("2024\t2025\n1\t2", WITH_TH)).toMatch(
      /^\| 2024 \| 2025 \|\n/,
    );
  });

  it("reads quoted cells with tabs, quotes and line breaks", () => {
    expect(
      pastedTable('Note\tWho\n"line one\nline ""two""\tx"\tAda', SHEET),
    ).toBe(
      '| Note | Who |\n| --- | --- |\n| line one line "two" x | Ada |\n\n',
    );
  });

  it("escapes pipes in cells", () => {
    expect(pastedTable("A\tB\na|b\tc", SHEET)).toContain("| a\\|b | c |");
  });

  it("starts on a new block after text", () => {
    expect(pastedTable("A\tB\n1\t2", SHEET, "Intro")).toMatch(/^\n\n\| A/);
    expect(pastedTable("A\tB\n1\t2", SHEET, "Intro\n")).toMatch(/^\n\| A/);
    expect(pastedTable("A\tB\n1\t2", SHEET, "Intro\n\n")).toMatch(/^\| A/);
  });

  it("handles Windows line endings", () => {
    expect(pastedTable("A\tB\r\n1\t2\r\n", SHEET)).toBe(
      "| A | B |\n| --- | --- |\n| 1 | 2 |\n\n",
    );
  });

  it.each([
    ["no table in the HTML", "A\tB\n1\t2", "<p>A B</p>"],
    ["no HTML", "A\tB\n1\t2", ""],
    ["one row", "A\tB", SHEET],
    ["one column", "A\nB", SHEET],
    ["ragged rows", "A\tB\n1\t2\t3", SHEET],
    ["a page with text around a table", "Title\nA\tB\n1\t2", SHEET],
  ])("returns null for %s", (_, plain, html) => {
    expect(pastedTable(plain, html)).toBeNull();
  });
});
