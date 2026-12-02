import { createDataTableSchema, tableInsertRowSchema } from "@sokosumi/utils";
import { parseTsv } from "./sheet-clipboard";
import { detectColumn } from "./sheet-columns";
import { type TableCopy } from "./table-copy";
import { tableImportBatches } from "./table-import";
import { parseTableInput } from "./table-value";

/**
 * A table made from what a spreadsheet put on the clipboard: the first line
 * names the columns, the rest are rows, and each column takes the type its
 * values say. Returns null when there is nothing to make a table from.
 */
export function planPastedTable(
  text: string,
  title: string,
  blankHeader: (number: number) => string,
): TableCopy | null {
  const lines = parseTsv(text.replace(/\r?\n$/, "")).filter((line) =>
    line.some((cell) => cell.trim()),
  );
  if (lines.length < 1 || lines[0].length < 1) return null;
  const width = Math.min(100, Math.max(...lines.map((line) => line.length)));
  const body = lines.slice(1, 10_001);
  const columns = Array.from({ length: width }, (_, i) => ({
    id: crypto.randomUUID(),
    name: lines[0][i]?.trim() || blankHeader(i + 1),
    ...detectColumn(body.map((line) => line[i] ?? "")),
  }));
  const key = crypto.randomUUID();
  const rows = body.map((line) =>
    tableInsertRowSchema.parse({
      values: Object.fromEntries(
        columns.map((column, i) => [
          column.id,
          parseTableInput(column, line[i] ?? ""),
        ]),
      ),
    }),
  );
  return {
    plan: {
      table: createDataTableSchema.parse({ key, title, columns, rows: [] }),
      batches: tableImportBatches(key, rows),
    },
    done: 0,
  };
}
