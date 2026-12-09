import type { DataTableSummary } from "@sokosumi/core-client";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";

import { PROJECT_TABLES_SHOWN, ProjectTables } from "./project-tables";

const labels = { title: "title", empty: "empty", open: "open", all: "all" };
const formatDate = () => "8 Dec 2026";

function tables(count: number) {
  return Array.from(
    { length: count },
    (_, i) =>
      ({
        id: `00000000-0000-4000-8000-00000000000${i}`,
        title: `Table ${i + 1}`,
        updatedAt: new Date("2026-12-08T10:00:00Z"),
      }) as unknown as DataTableSummary,
  );
}

afterEach(cleanup);

it("links each table on the project to its page", () => {
  render(
    <ProjectTables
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
      tables={tables(PROJECT_TABLES_SHOWN + 1)}
      formatDate={formatDate}
      labels={labels}
    />,
  );
  expect(screen.getAllByRole("listitem")).toHaveLength(PROJECT_TABLES_SHOWN);
  expect(screen.getByRole("link", { name: "all" }).getAttribute("href")).toBe(
    "/tables",
  );
});

it("says where to put a table when the project has none", () => {
  render(<ProjectTables tables={[]} formatDate={formatDate} labels={labels} />);
  expect(screen.getByText("empty")).toBeTruthy();
  expect(screen.queryByRole("list")).toBeNull();
});
