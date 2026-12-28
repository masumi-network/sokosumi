import type { DataTableSummary } from "@sokosumi/core-client";
import { Table2 } from "lucide-react";
import { type ListColumn, ListRow, ListTable } from "@/components/list-table";

import {
  PROJECT_SECTION_ROWS,
  ProjectOverviewSection,
} from "./project-overview-section";

/**
 * The Tables put on this Project, most recently changed first. A Table joins
 * from its own menu (Project…), so the empty state says where that is, and
 * the link opens Tables to pick one.
 */
export function ProjectTables({
  projectId,
  tables,
  formatDate,
  formatColumnCount,
  labels,
}: {
  projectId: string;
  tables: DataTableSummary[];
  formatDate: (value: Date) => string;
  formatColumnCount: (count: number) => string;
  labels: {
    title: string;
    empty: string;
    open: string;
    viewAll: string;
    name: string;
    columns: string;
    updated: string;
  };
}) {
  const shown = tables.slice(0, PROJECT_SECTION_ROWS);
  const columns: ListColumn<"columns" | "updated">[] = [
    {
      id: "columns",
      label: labels.columns,
      className: "hidden w-28 @xl/list:table-cell",
    },
    {
      id: "updated",
      label: labels.updated,
      className: "w-28 @xl/list:w-48",
    },
  ];

  return (
    <ProjectOverviewSection
      testId="project-tables"
      title={labels.title}
      // Core sends no total: a full section may hold more.
      count={tables.length < PROJECT_SECTION_ROWS ? tables.length : undefined}
      link={
        shown.length
          ? {
              href: `/tables?projectId=${encodeURIComponent(projectId)}`,
              label: labels.viewAll,
            }
          : { href: "/tables", label: labels.open }
      }
      empty={shown.length ? null : labels.empty}
    >
      <ListTable label={labels.title} title={labels.name} columns={columns}>
        {shown.map((table) => (
          <ListRow
            key={table.id}
            columns={columns}
            href={`/tables/${table.id}`}
            lead={
              <Table2 aria-hidden className="text-muted-foreground size-4" />
            }
            title={table.title}
            cells={{
              columns: formatColumnCount(table.columnCount),
              updated: formatDate(new Date(table.updatedAt)),
            }}
          />
        ))}
      </ListTable>
    </ProjectOverviewSection>
  );
}
