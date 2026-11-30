import type { TableColumn } from "@sokosumi/core-client";
import JSZip from "jszip";

const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const REL =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PKG = "http://schemas.openxmlformats.org/package/2006/relationships";
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

const XLSX_TYPE =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** Style ids in `STYLES`: 1 bold header, 2 date, 3 date and time. */
const STYLES = `${XML}<styleSheet xmlns="${MAIN}"><numFmts count="2"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/><numFmt numFmtId="165" formatCode="yyyy-mm-dd hh:mm"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;

/** Characters XML 1.0 has no place for. */
const XML_INVALID = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;

function escape(text: string): string {
  return text
    .replace(XML_INVALID, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function columnName(index: number): string {
  let name = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26))
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
}

/** Excel's limit on the characters in one cell. */
const EXCEL_CELL_LIMIT = 32_767;
/** Thrown for a longer cell; `tableError` translates it and points to CSV. */
export const XLSX_CELL_ERROR = "Cell exceeds Excel's 32,767 characters";
/**
 * 1900-03-01: Excel counts a 29 February 1900 that never was, so earlier
 * serials are a day off, and dates before 1900 have none. Those stay text.
 */
const EXCEL_LEAP_BUG_END = Date.UTC(1900, 2, 1);

/** Days since Excel's 1900 epoch, with the time of day as a fraction. */
function serial(ms: number): number {
  return ms / 86_400_000 + 25_569;
}

function cell(ref: string, column: TableColumn, value: unknown): string {
  if (value == null || (Array.isArray(value) && value.length === 0)) return "";
  if (column.type === "number" && typeof value === "number")
    return `<c r="${ref}"><v>${value}</v></c>`;
  if (column.type === "checkbox" && typeof value === "boolean")
    return `<c r="${ref}" t="b"><v>${value ? 1 : 0}</v></c>`;
  if (column.type === "date" && typeof value === "string") {
    const ms = Date.parse(`${value}T00:00:00Z`);
    if (ms >= EXCEL_LEAP_BUG_END)
      return `<c r="${ref}" s="2"><v>${serial(ms)}</v></c>`;
  }
  if (column.type === "last_updated" && typeof value === "string") {
    const ms = Date.parse(value);
    if (ms >= EXCEL_LEAP_BUG_END)
      return `<c r="${ref}" s="3"><v>${serial(ms)}</v></c>`;
  }
  // Everything else, IDs with leading zeros and "=..." included, stays text.
  const text = Array.isArray(value) ? value.join("; ") : String(value);
  if (text.length > EXCEL_CELL_LIMIT) throw new Error(XLSX_CELL_ERROR);
  return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escape(text)}</t></is></c>`;
}

/**
 * Excel's sheet names: at most 31 characters, none of `[]:*?/\\`, no
 * apostrophe at either end, and never its reserved `History`.
 */
function sheetName(title: string): string {
  // Drop what escape() would drop first, so it cannot uncover History later.
  const name = title
    .replace(XML_INVALID, "")
    .replace(/[[\]:*?/\\]/g, "")
    .trim()
    .slice(0, 31)
    .replace(/^[\s']+|[\s']+$/g, "");
  return name && name.toLowerCase() !== "history" ? name : "Sheet1";
}

/**
 * A one-sheet `.xlsx` of `rows` (header first, as `tableRows` returns them):
 * a bold header, numbers as numbers, dates as dates, checkboxes as TRUE or
 * FALSE, and every other value as text, so nothing turns into a formula.
 */
export async function encodeTableXlsx(
  title: string,
  columns: TableColumn[],
  rows: unknown[][],
): Promise<Blob> {
  const [header = [], ...body] = rows;
  const sheetRows = [
    `<row r="1">${header
      .map(
        (name, index) =>
          `<c r="${columnName(index)}1" t="inlineStr" s="1"><is><t xml:space="preserve">${escape(String(name))}</t></is></c>`,
      )
      .join("")}</row>`,
    ...body.map(
      (row, rowIndex) =>
        `<row r="${rowIndex + 2}">${columns
          .map((column, index) =>
            cell(`${columnName(index)}${rowIndex + 2}`, column, row[index]),
          )
          .join("")}</row>`,
    ),
  ];
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
  );
  zip.file(
    "_rels/.rels",
    `${XML}<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
  );
  zip.file(
    "xl/workbook.xml",
    `${XML}<workbook xmlns="${MAIN}" xmlns:r="${REL}"><bookViews><workbookView/></bookViews><sheets><sheet name="${escape(sheetName(title))}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
  );
  zip.file(
    "xl/_rels/workbook.xml.rels",
    `${XML}<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${REL}/styles" Target="styles.xml"/></Relationships>`,
  );
  zip.file("xl/styles.xml", STYLES);
  zip.file(
    "xl/worksheets/sheet1.xml",
    `${XML}<worksheet xmlns="${MAIN}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" state="frozen"/></sheetView></sheetViews><sheetData>${sheetRows.join("")}</sheetData></worksheet>`,
  );
  return zip.generateAsync({ type: "blob", mimeType: XLSX_TYPE });
}
