import type { TableColumn } from "@sokosumi/core-client";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { readSpreadsheet } from "@/lib/spreadsheet-file";
import { tableError } from "./table-value";
import { encodeTableXlsx } from "./table-xlsx";

const columns = [
  { id: "id", name: "Kunden-Nr.", type: "text" },
  { id: "name", name: "Größe & <Name>", type: "text" },
  { id: "score", name: "Score", type: "number" },
  { id: "due", name: "Due", type: "date" },
  { id: "done", name: "Done", type: "checkbox" },
  { id: "tags", name: "Tags", type: "multiple_select" },
  { id: "updated", name: "Updated", type: "last_updated" },
] as TableColumn[];

const rows: unknown[][] = [
  columns.map((column) => column.name),
  [
    "007",
    "Zoë\u0007",
    0,
    "2026-11-29",
    false,
    ["a", "b"],
    "2026-11-29T13:45:00.000Z",
  ],
  [null, "=1+1", -1.5, null, true, [], null],
];

async function sheetXml(
  blob: Blob,
  part = "xl/worksheets/sheet1.xml",
): Promise<string> {
  const zip = await JSZip.loadAsync(await blob.arrayBuffer());
  return (await zip.file(part)?.async("string")) ?? "";
}

async function sheetName(title: string): Promise<string | undefined> {
  const blob = await encodeTableXlsx(title, columns, [rows[0] ?? []]);
  const [sheet] = await readSpreadsheet("xlsx", await blob.arrayBuffer());
  return sheet?.name;
}

describe("encodeTableXlsx", () => {
  it("opens as a workbook whose cells read as Excel shows them", async () => {
    const blob = await encodeTableXlsx("Leads: Q4/2026", columns, rows);
    const [sheet] = await readSpreadsheet("xlsx", await blob.arrayBuffer());

    expect(sheet?.name).toBe("Leads Q42026");
    expect(sheet?.rows.map((row) => row.map((cell) => cell.text))).toEqual([
      columns.map((column) => column.name),
      ["007", "Zoë", "0", "2026-11-29", "FALSE", "a; b", "2026-11-29 13:45"],
      ["", "=1+1", "-1.5", "", "TRUE", "", ""],
    ]);
    expect(sheet?.rows[0]?.every((cell) => cell.bold)).toBe(true);
    expect(sheet?.rows[1]?.[2]?.numeric).toBe(true);
    expect(sheet?.rows[1]?.[0]?.numeric).toBe(false);
  });

  it("keeps IDs and formula-like text as text and dates as date serials", async () => {
    const xml = await sheetXml(await encodeTableXlsx("Leads", columns, rows));

    expect(xml).toContain(
      '<c r="A2" t="inlineStr"><is><t xml:space="preserve">007</t></is></c>',
    );
    expect(xml).toContain(
      '<c r="B3" t="inlineStr"><is><t xml:space="preserve">=1+1</t></is></c>',
    );
    expect(xml).not.toContain("<f>");
    // 2026-11-29 is day 46355 counted from 1900 the way Excel does.
    expect(xml).toContain('<c r="D2" s="2"><v>46355</v></c>');
    expect(xml).toContain('<c r="E2" t="b"><v>0</v></c>');
    expect(xml).toContain('<c r="C2"><v>0</v></c>');
  });

  it("names the sheet Sheet1 when the title has no usable characters", async () => {
    const blob = await encodeTableXlsx("[*?]", columns, [rows[0] ?? []]);
    const [sheet] = await readSpreadsheet("xlsx", await blob.arrayBuffer());

    expect(sheet?.name).toBe("Sheet1");
  });

  it("names the frozen header's view in the workbook", async () => {
    const blob = await encodeTableXlsx("Leads", columns, rows);

    expect(await sheetXml(blob)).toContain('workbookViewId="0"');
    expect(await sheetXml(blob, "xl/workbook.xml")).toMatch(
      /<bookViews><workbookView\/><\/bookViews><sheets>/,
    );
  });

  it("keeps dates before 1 March 1900 as text, past Excel's leap-day bug", async () => {
    const dates = [columns[3]] as TableColumn[];
    const xml = await sheetXml(
      await encodeTableXlsx("Dates", dates, [
        ["Due"],
        ["1899-12-31"],
        ["1900-01-01"],
        ["1900-02-28"],
        ["1900-03-01"],
      ]),
    );

    for (const [ref, date] of [
      ["A2", "1899-12-31"],
      ["A3", "1900-01-01"],
      ["A4", "1900-02-28"],
    ])
      expect(xml).toContain(
        `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${date}</t></is></c>`,
      );
    // Excel counts 1900-02-29, a day that never was, so 1 March is day 61.
    expect(xml).toContain('<c r="A5" s="2"><v>61</v></c>');
  });

  it("refuses a cell longer than Excel's 32,767 characters and points to CSV", async () => {
    const text = [columns[1]] as TableColumn[];
    await expect(
      encodeTableXlsx("Notes", text, [["Note"], ["a".repeat(32_767)]]),
    ).resolves.toBeInstanceOf(Blob);

    const error = await encodeTableXlsx("Notes", text, [
      ["Note"],
      ["a".repeat(32_768)],
    ]).catch((caught: unknown) => caught);
    expect(tableError(error, (key) => key)).toBe("errors.xlsxCell");
  });

  it("drops edge apostrophes and Excel's reserved History from sheet names", async () => {
    expect(await sheetName("'Q4 leads'")).toBe("Q4 leads");
    expect(await sheetName(`${"a".repeat(30)}'b`)).toBe("a".repeat(30));
    expect(await sheetName("History")).toBe("Sheet1");
    expect(await sheetName(" history ")).toBe("Sheet1");
    expect(await sheetName("''")).toBe("Sheet1");
    expect(await sheetName("' 'Q4' '")).toBe("Q4");
    expect(await sheetName("His\u0007tory")).toBe("Sheet1");
  });
});
