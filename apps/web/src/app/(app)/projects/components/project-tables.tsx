import type { DataTableSummary } from "@sokosumi/core-client";
import { Table2 } from "lucide-react";
import Link from "next/link";

/** Rows the Overview shows; one more is read to know whether to offer All tables. */
export const PROJECT_TABLES_SHOWN = 5;

/**
 * The Tables put on this Project, most recently changed first. A Table joins
 * from its own menu (Project…), so the empty state says where that is.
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
  labels: { title: string; empty: string; open: string; all: string };
}) {
  const shown = tables.slice(0, PROJECT_TABLES_SHOWN);

  return (
    <section className="space-y-2" data-testid="project-tables">
      <h2 className="text-muted-foreground text-xs font-medium">
        {labels.title}
      </h2>
      {shown.length ? (
        <ul className="divide-border divide-y rounded-md border">
          {shown.map((table) => (
            <li key={table.id}>
              <Link
                href={`/tables/${table.id}`}
                className="hover:bg-muted focus-visible:ring-ring flex min-h-11 items-center gap-3 px-3 py-2 outline-none focus-visible:ring-2 focus-visible:ring-inset"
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
        <p className="text-muted-foreground text-sm">{labels.empty}</p>
      )}
      <Link
        href={
          tables.length > PROJECT_TABLES_SHOWN
            ? `/tables?projectId=${encodeURIComponent(projectId)}`
            : "/tables"
        }
        className="text-muted-foreground hover:text-foreground inline-flex min-h-6 items-center text-sm underline-offset-4 hover:underline"
      >
        {tables.length > PROJECT_TABLES_SHOWN ? labels.all : labels.open}
      </Link>
    </section>
  );
}
