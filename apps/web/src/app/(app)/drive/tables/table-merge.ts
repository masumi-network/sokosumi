import type { TableColumn, TableRow } from "@sokosumi/core-client";
import { sanitizeDriveFileName } from "@sokosumi/utils";
import { tableValueText } from "./table-value";

/** The Table editor's page, and so the most rows one Make documents run takes. */
export const TABLE_PAGE_SIZE = 50;

const PLACEHOLDER = /\{\{([^{}]+)\}\}/g;

function columnNamed(columns: TableColumn[], name: string) {
  const exact = name.trim();
  const wanted = exact.toLowerCase();
  return (
    columns.find((column) => column.name.trim() === exact) ??
    columns.find((column) => column.name.trim().toLowerCase() === wanted)
  );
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

/**
 * One `.md` name per row. Files stores a file under a sanitized path (ASCII
 * letters, digits, `.`, `_`, `-`), so names are kept apart on that path, not
 * on what people read: a name with no ASCII left gets its row number, and a
 * clash gets ` (2)`, ` (3)`…
 */
export function documentNames(cells: string[], fallback: string): string[] {
  const taken = new Set<string>();
  const pathOf = (name: string) =>
    sanitizeDriveFileName(`${name}.md`).toLowerCase();
  return cells.map((cell, index) => {
    const text = cell.replace(/[/\\]/g, "-").replace(/\s+/g, " ").trim();
    const row = `${fallback} ${index + 1}`;
    const base = !text
      ? row
      : /[A-Za-z0-9]/.test(text)
        ? text.slice(0, 120)
        : `${text.slice(0, 100)} (${row})`;
    let name = base;
    for (let n = 2; taken.has(pathOf(name)); n++) name = `${base} (${n})`;
    taken.add(pathOf(name));
    return `${name}.md`;
  });
}
