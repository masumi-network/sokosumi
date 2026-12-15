import type { DataTableSummary } from "@sokosumi/core-client";
import { Table2 } from "lucide-react";
import Link from "next/link";
import { WORKSPACE_COLUMN_FOCUS_RING } from "@/app/projects/components/workspace-column-row";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
  HOLDER_ITEM_HOVER_CLASS,
} from "@/components/ui/holder-surface";
import { cn } from "@/lib/utils";

/** Rows the Overview shows; the link opens the rest. */
export const PROJECT_TABLES_SHOWN = 5;

/**
 * The Tables put on this Project, most recently changed first, in the same
 * panel as Needs you: its label and its one link inside the gray holder, the
 * rows in one bordered list. A Table joins from its own menu (Project…), so
 * the empty state says where that is, and the link opens Tables to pick one.
 */
export function ProjectTables({
  projectId,
  tables,
  formatDate,
  labels,
}: {
  projectId: string;
  tables: DataTableSummary[];
  formatDate: (value: Date) => string;
  labels: { title: string; empty: string; open: string };
}) {
  const shown = tables.slice(0, PROJECT_TABLES_SHOWN);

  return (
    <section
      data-testid="project-tables"
      aria-label={labels.title}
      className={cn(HOLDER_CLASS, "flex flex-col gap-2")}
    >
      <div className="flex min-h-6 items-center justify-between gap-3 px-2">
        <h2 className="text-muted-foreground text-xs font-medium">
          {labels.title}
        </h2>
        <Link
          href={
            shown.length
              ? `/tables?projectId=${encodeURIComponent(projectId)}`
              : "/tables"
          }
          className={cn(
            WORKSPACE_COLUMN_FOCUS_RING,
            "text-muted-foreground hover:text-foreground hit-area inline-flex min-h-6 items-center rounded-sm text-xs font-medium transition-colors",
          )}
        >
          {labels.open}
        </Link>
      </div>
      {shown.length ? (
        <ul
          className={cn(
            HOLDER_ITEM_CLASS,
            "divide-border flex flex-col divide-y overflow-hidden",
          )}
        >
          {shown.map((table) => (
            <li key={table.id}>
              <Link
                href={`/tables/${table.id}`}
                className={cn(
                  HOLDER_ITEM_HOVER_CLASS,
                  WORKSPACE_COLUMN_FOCUS_RING,
                  "flex min-h-11 items-center gap-3 px-3 py-2",
                )}
              >
                <Table2
                  aria-hidden
                  className="text-muted-foreground size-4 shrink-0"
                />
                <span className="min-w-0 flex-1 truncate text-sm font-medium">
                  {table.title}
                </span>
                <span className="text-muted-foreground shrink-0 text-xs tabular-nums">
                  {formatDate(new Date(table.updatedAt))}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p
          className={cn(
            HOLDER_ITEM_CLASS,
            "text-muted-foreground px-3 py-2.5 text-sm",
          )}
        >
          {labels.empty}
        </p>
      )}
    </section>
  );
}
