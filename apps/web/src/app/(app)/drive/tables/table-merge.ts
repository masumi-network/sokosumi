import type { TableColumn, TableRow } from "@sokosumi/core-client";
import { tableValueText } from "./table-value";

const PLACEHOLDER = /\{\{([^{}]+)\}\}/g;

function columnNamed(columns: TableColumn[], name: string) {
  const wanted = name.trim().toLowerCase();
  return columns.find((column) => column.name.trim().toLowerCase() === wanted);
}

/** The template with each `{{Column}}` replaced by that row's cell text. */
export function fillTemplate(
  template: string,
  columns: TableColumn[],
  values: TableRow["values"],
): string {
  return template.replace(PLACEHOLDER, (match, name: string) => {
    const column = columnNamed(columns, name);
    return column ? tableValueText(values[column.id] ?? null) : match;
  });
}

/** Placeholders that name no column, so the person can fix a typo first. */
export function unknownPlaceholders(
  template: string,
  columns: TableColumn[],
): string[] {
  const names = Array.from(template.matchAll(PLACEHOLDER), (m) => m[1].trim());
  return [...new Set(names)].filter((name) => !columnNamed(columns, name));
}

/** A starting template that already shows every column, to edit from. */
export function defaultTemplate(columns: TableColumn[]): string {
  const [first, ...rest] = columns;
  if (!first) return "";
  return [
    `# {{${first.name}}}\n`,
    ...rest.map((column) => `**${column.name}:** {{${column.name}}}\n`),
  ].join("\n");
}

/** One `.md` name per row: slashes made safe, empty cells numbered, repeats suffixed. */
export function documentNames(cells: string[], fallback: string): string[] {
  const seen = new Map<string, number>();
  return cells.map((cell, index) => {
    const base =
      cell.replace(/[/\\]/g, "-").replace(/\s+/g, " ").trim().slice(0, 120) ||
      `${fallback} ${index + 1}`;
    const key = base.toLowerCase();
    const count = (seen.get(key) ?? 0) + 1;
    seen.set(key, count);
    return count === 1 ? `${base}.md` : `${base} (${count}).md`;
  });
}
