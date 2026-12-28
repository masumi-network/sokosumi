import { z } from "zod";
import {
  tableColumnInputSchema,
  tableCountDefaultSchema,
  tableEvidenceSchema,
  tableValueSchema,
  tableValuesSchema,
} from "./data-table.js";

export function validateTableValues(
  columns: Array<z.infer<typeof tableColumnInputSchema> & { id: string }>,
  values: z.infer<typeof tableValuesSchema>,
  evidence: z.infer<typeof tableEvidenceSchema>,
): void {
  if (
    new TextEncoder().encode(JSON.stringify({ values, evidence })).byteLength >
    64000
  )
    throw new Error("A row is limited to 64 KB of values and sources");
  const byId = new Map(columns.map((column) => [column.id, column]));
  for (const id of Object.keys(evidence)) {
    if (!byId.has(id) || !(id in values))
      throw new Error("Evidence must accompany a value in an existing column");
  }
  for (const [id, value] of Object.entries(values)) {
    const column = byId.get(id);
    if (!column) throw new Error("Unknown column ID");
    if (column.type === "last_updated")
      throw new Error(`${column.name} is filled automatically`);
    if (value === null) continue;
    let valid = false;
    switch (column.type) {
      case "text":
        valid = typeof value === "string" && value.length <= 2000;
        break;
      case "long_text":
        valid = typeof value === "string";
        break;
      case "number":
        valid = typeof value === "number" && Number.isFinite(value);
        break;
      case "checkbox":
        valid = typeof value === "boolean";
        break;
      case "date":
        valid =
          typeof value === "string" &&
          /^\d{4}-\d{2}-\d{2}$/.test(value) &&
          !Number.isNaN(Date.parse(value)) &&
          new Date(value).toISOString().slice(0, 10) === value;
        break;
      case "url":
        valid =
          typeof value === "string" &&
          z.url().safeParse(value).success &&
          /^https?:\/\//.test(value);
        break;
      case "email":
        valid = typeof value === "string" && z.email().safeParse(value).success;
        break;
      case "single_select":
        valid = typeof value === "string" && column.options.includes(value);
        break;
      case "multiple_select":
        valid =
          Array.isArray(value) &&
          new Set(value).size === value.length &&
          value.every((item) => column.options.includes(item));
        break;
    }
    if (!valid)
      throw new Error(`Invalid ${column.type} value for ${column.name}`);
  }
}

type TableValues = z.infer<typeof tableValuesSchema>;
interface ColumnDefault {
  id: string;
  type?: string;
  defaultValue?: unknown;
}
export interface TableCount {
  /** The text every value repeats before its number. */
  prefix: string;
  start: number;
  /** Numbers are padded with zeros to this many digits. */
  width: number;
}

/** How a column's default counts, or null when it is a fixed value, none, or cannot count in this type. */
export function tableCount({
  type,
  defaultValue,
}: Omit<ColumnDefault, "id">): TableCount | null {
  const parsed = tableCountDefaultSchema.safeParse(defaultValue);
  if (!parsed.success) return null;
  const digits = /\d{1,9}$/.exec(parsed.data.countFrom)![0];
  const prefix = parsed.data.countFrom.slice(0, -digits.length);
  if (type !== "text" && !(type === "number" && !prefix)) return null;
  return { prefix, start: Number(digits), width: digits.length };
}

/** The text of a count's nth value, such as "INV-0042". */
export function tableCountText(count: TableCount, number: number): string {
  return count.prefix + String(number).padStart(count.width, "0");
}

/** Longer numbers are not counted, so a count stops here rather than repeat one. */
const LAST_COUNT = 999_999_999_999_999;

/** The number a cell holds in this count, or -1 when it is not one of its values. */
function countedNumber({ prefix }: TableCount, value: unknown): number {
  const text = String(value ?? "");
  const digits = text.slice(prefix.length);
  return text.startsWith(prefix) && /^\d{1,15}$/.test(digits)
    ? Number(digits)
    : -1;
}

/**
 * New rows' values with each left-out column's default filled in; an explicit
 * null stays blank. A counting default continues after the highest number in
 * `highest` (what the table holds, by column ID) and in these rows, and throws
 * when no number is left.
 */
export function withColumnDefaults(
  columns: ReadonlyArray<ColumnDefault>,
  rows: ReadonlyArray<TableValues>,
  highest: ReadonlyMap<string, number> = new Map(),
): TableValues[] {
  const filled = rows.map((values) => ({ ...values }));
  for (const column of columns) {
    const { id, defaultValue } = column;
    if (defaultValue == null) continue;
    const count = tableCount(column);
    let last = count
      ? Math.max(
          count.start - 1,
          highest.get(id) ?? -1,
          ...filled.map((values) => countedNumber(count, values[id])),
        )
      : 0;
    for (const values of filled) {
      if (id in values) continue;
      if (!count) values[id] = defaultValue as z.infer<typeof tableValueSchema>;
      else {
        if (++last > LAST_COUNT)
          throw new Error(`A column cannot count past ${LAST_COUNT}`);
        values[id] =
          column.type === "number" ? last : tableCountText(count, last);
      }
    }
  }
  return filled;
}
