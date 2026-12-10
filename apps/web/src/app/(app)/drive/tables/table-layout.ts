import type { TableColumn } from "@sokosumi/core-client";

const DEFAULT_WIDTH: Record<TableColumn["type"], number> = {
  text: 200,
  long_text: 320,
  number: 120,
  date: 140,
  checkbox: 100,
  url: 220,
  email: 220,
  single_select: 160,
  multiple_select: 220,
  last_updated: 176,
};

export type ColumnLayout = Partial<Pick<TableColumn, "width" | "wrap">>;

export function columnWidth(column: Pick<TableColumn, "type" | "width">) {
  return column.width ?? DEFAULT_WIDTH[column.type];
}
