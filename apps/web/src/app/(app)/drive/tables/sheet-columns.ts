import type { TableColumn } from "@sokosumi/core-client";

const NUMBER = /^-?\d+([.,]\d+)?$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The column type that holds every non-empty pasted value, or text. */
export function detectColumnType(values: string[]): TableColumn["type"] {
  const filled = values.map((value) => value.trim()).filter(Boolean);
  if (!filled.length) return "text";
  if (filled.every((value) => NUMBER.test(value))) return "number";
  if (filled.every((value) => DATE.test(value))) return "date";
  if (filled.every((value) => /^(true|false)$/i.test(value))) return "checkbox";
  return "text";
}
