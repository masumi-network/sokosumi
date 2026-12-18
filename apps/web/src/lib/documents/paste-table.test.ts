import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { cellText, pastedTable, tableCells, tablePasteAt } from "./paste-table";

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
      "|  |  |\n| ---: | ---: |\n| 2024 | 120 |\n| 2025 | $1,400.50 |\n\n",
    );
  });

  it("right-aligns columns where every filled cell is a number", () => {
    expect(
      pastedTable(
        "Shop\tOrders\tWhen\nBakery\t1,240\t2025-10-06\nBooks\t\t2025-10-13",
        SHEET,
      ),
    ).toContain("| --- | ---: | --- |");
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

  it("keeps a cell with a backslash before a pipe whole", () => {
    const md = pastedTable("A\tB\na\\|b\tc\nd\\\te", SHEET) ?? "";
    const rows = gfmRows(md);
    expect(rows).toEqual([
      ["A", "B"],
      ["a\\\\\\|b", "c"],
      ["d\\\\", "e"],
    ]);
    expect(rows.slice(1).map((r) => r.map(cellText))).toEqual([
      ["a\\|b", "c"],
      ["d\\", "e"],
    ]);
  });

  it("splits rows the way the GFM parser does", () => {
    const md = "| a\\\\| b | c\\|d |\n| --- | --- | --- |\n| 1 | 2 | 3 |\n";
    expect(gfmRows(md)).toEqual([
      ["a\\\\", "b", "c\\|d"],
      ["1", "2", "3"],
    ]);
    expect(md.split("\n").slice(0, 1).map(tableCells)).toEqual([
      ["a\\\\", "b", "c\\|d"],
    ]);
  });

  it("uses only the first row's header cells", () => {
    const rowHeaders =
      "<table><tr><td>2024</td><td>1</td></tr><tr><th>Total</th><td>2</td></tr></table>";
    expect(pastedTable("2024\t1\nTotal\t2", rowHeaders)).toMatch(
      /^\| {2}\| {2}\|\n/,
    );
    const thead =
      "<table><thead><tr><td>2024</td><td>2025</td></tr></thead><tr><td>1</td><td>2</td></tr></table>";
    expect(pastedTable("2024\t2025\n1\t2", thead)).toMatch(
      /^\| 2024 \| 2025 \|\n/,
    );
  });

  it("starts on a new block after text", () => {
    expect(pastedTable("A\tB\n1\t2", SHEET, "Intro")).toMatch(/^\n\n\| A/);
    expect(pastedTable("A\tB\n1\t2", SHEET, "Intro\n")).toMatch(/^\n\| A/);
    expect(pastedTable("A\tB\n1\t2", SHEET, "Intro\n\n")).toMatch(/^\| A/);
  });

  it("handles Windows line endings", () => {
    expect(pastedTable("A\tB\r\n1\t2\r\n", SHEET)).toBe(
      "| A | B |\n| ---: | ---: |\n| 1 | 2 |\n\n",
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

describe("tablePasteAt", () => {
  const RANGE = "A\tB\n1\t2";

  it("converts a paste in ordinary text", () => {
    expect(tablePasteAt(stateAt("Intro\n\n"), RANGE, SHEET)).toBe(
      "| A | B |\n| ---: | ---: |\n| 1 | 2 |\n\n",
    );
  });

  it.each([
    ["a fenced code block", "```\ncode\n", "```"],
    ["an unclosed fence", "~~~\n", ""],
    ["an indented code block", "Intro\n\n    co", "de"],
    ["inline code", "Use `x", "` here"],
  ])("leaves a paste inside %s to the normal paste", (_, before, after) => {
    expect(tablePasteAt(stateAt(before, after), RANGE, SHEET)).toBeNull();
  });
});

function stateAt(before: string, after = "") {
  return EditorState.create({
    doc: before + after,
    selection: { anchor: before.length },
    extensions: [markdown({ base: markdownLanguage })],
  });
}

/** Cell source of every table row, as the editor's GFM parser reads it. */
function gfmRows(md: string): string[][] {
  const state = EditorState.create({
    doc: md,
    extensions: [markdown({ base: markdownLanguage })],
  });
  const rows: string[][] = [];
  ensureSyntaxTree(state, state.doc.length, 5000)?.iterate({
    enter(node) {
      if (node.name === "TableHeader" || node.name === "TableRow") {
        const cells: string[] = [];
        for (let c = node.node.firstChild; c; c = c.nextSibling)
          if (c.name === "TableCell") cells.push(state.sliceDoc(c.from, c.to));
        rows.push(cells);
        return false;
      }
    },
  });
  return rows;
}
