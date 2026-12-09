import type { DataTableSummary } from "@sokosumi/core-client";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";

import { PROJECT_TABLES_SHOWN, ProjectTables } from "./project-tables";

const labels = { title: "title", empty: "empty", open: "open", all: "all" };
const formatDate = () => "8 Dec 2026";

const PROJECT_ID = "00000000-0000-4000-8000-0000000000a1";

function tables(count: number): DataTableSummary[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `00000000-0000-4000-8000-00000000000${i}`,
    workspaceId: "00000000-0000-4000-8000-0000000000ff",
    projectId: PROJECT_ID,
    title: `Table ${i + 1}`,
    description: "",
    createdBy: "user",
    version: 1,
    archivedAt: null,
    createdAt: new Date("2026-12-01T10:00:00Z"),
    updatedAt: new Date("2026-12-08T10:00:00Z"),
    columnCount: 2,
  }));
}

afterEach(cleanup);

it("links each table on the project to its page", () => {
  render(
    <ProjectTables
      projectId={PROJECT_ID}
      tables={tables(2)}
      formatDate={formatDate}
      labels={labels}
    />,
  );
  const link = screen.getByRole("link", { name: /Table 1/ });
  expect(link.getAttribute("href")).toBe(
    "/tables/00000000-0000-4000-8000-000000000000",
  );
  expect(screen.getAllByRole("listitem")).toHaveLength(2);
  expect(screen.getByRole("link", { name: "open" })).toBeTruthy();
});

it("shows five and offers All tables when there are more", () => {
  render(
    <ProjectTables
      projectId={PROJECT_ID}
      tables={tables(PROJECT_TABLES_SHOWN + 1)}
      formatDate={formatDate}
      labels={labels}
    />,
  );
  expect(screen.getAllByRole("listitem")).toHaveLength(PROJECT_TABLES_SHOWN);
  expect(screen.getByRole("link", { name: "all" }).getAttribute("href")).toBe(
    `/tables?projectId=${PROJECT_ID}`,
  );
});

it("says where to put a table when the project has none", () => {
  render(
    <ProjectTables
      projectId={PROJECT_ID}
      tables={[]}
      formatDate={formatDate}
      labels={labels}
    />,
  );
  expect(screen.getByText("empty")).toBeTruthy();
  expect(screen.queryByRole("list")).toBeNull();
});
