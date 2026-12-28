import type { DataTableSummary } from "@sokosumi/core-client";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";

import { PROJECT_SECTION_ROWS } from "./project-overview-section";
import { ProjectTables } from "./project-tables";

const labels = {
  title: "title",
  empty: "empty",
  open: "open",
  viewAll: "viewAll",
  name: "name",
  columns: "columns",
  updated: "updated",
};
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

function renderTables(count: number) {
  render(
    <ProjectTables
      projectId={PROJECT_ID}
      tables={tables(count)}
      formatDate={formatDate}
      formatColumnCount={(count) => `${count} columns`}
      labels={labels}
    />,
  );
}

afterEach(cleanup);

/** The rows under the column heads. */
function rows() {
  return screen.getAllByRole("row").slice(1);
}

it("is one labelled section linking each table and the project's tables list", () => {
  renderTables(2);
  const section = screen.getByRole("region", { name: "title" });
  expect(
    within(section).getByRole("heading", { level: 2, name: "title 2" }),
  ).toBeTruthy();
  expect(
    screen.getByRole("link", { name: /Table 1/ }).getAttribute("href"),
  ).toBe("/tables/00000000-0000-4000-8000-000000000000");
  expect(rows()).toHaveLength(2);
  expect(within(rows()[0]).getByText("2 columns")).toBeTruthy();
  expect(within(rows()[0]).getByText("8 Dec 2026")).toBeTruthy();
  expect(
    screen.getByRole("link", { name: "viewAll: title" }).getAttribute("href"),
  ).toBe(`/tables?projectId=${PROJECT_ID}`);
});

it("shows at most five rows, and no count it cannot know", () => {
  renderTables(PROJECT_SECTION_ROWS + 2);
  expect(rows()).toHaveLength(PROJECT_SECTION_ROWS);
  expect(screen.getByRole("heading", { level: 2, name: "title" })).toBeTruthy();
});

it("says where to put a table when the project has none, and opens all tables", () => {
  renderTables(0);
  expect(screen.getByText("empty")).toBeTruthy();
  expect(screen.queryByRole("table")).toBeNull();
  expect(
    screen.getByRole("link", { name: "open: title" }).getAttribute("href"),
  ).toBe("/tables");
});
