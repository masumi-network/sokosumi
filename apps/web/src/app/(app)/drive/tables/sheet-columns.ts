import type { TableColumn } from "@sokosumi/core-client";

const NUMBER = /^-?(0|[1-9]\d*)([.,]\d+)?$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const URL = /^https?:\/\/\S+$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * The column type that holds every non-empty value: number, date, checkbox,
 * link, email, a select when a few short labels repeat, or text. Select
 * options come back with it.
 */
export function detectColumn(values: string[]): {
  type: TableColumn["type"];
  options: string[];
} {
  const filled = values.map((value) => value.trim()).filter(Boolean);
  const all = (test: RegExp) => filled.every((value) => test.test(value));
  const type = (t: TableColumn["type"]) => ({
    type: t,
    options: [] as string[],
  });
  if (!filled.length) return type("text");
  if (all(NUMBER)) return type("number");
  if (all(DATE)) return type("date");
  if (all(/^(true|false)$/i)) return type("checkbox");
  if (all(URL)) return type("url");
  if (all(EMAIL)) return type("email");
  const distinct = [...new Set(filled)];
  // A select: a handful of short labels that repeat across the rows.
  if (
    filled.length >= 6 &&
    distinct.length <= 8 &&
    distinct.length * 2 <= filled.length &&
    distinct.every((value) => value.length <= 24 && !value.includes(";"))
  )
    return { type: "single_select", options: distinct };
  return type("text");
}

export const detectColumnType = (values: string[]) => detectColumn(values).type;
