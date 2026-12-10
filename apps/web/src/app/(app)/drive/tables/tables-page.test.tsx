import type { DataTableSummary } from "@sokosumi/core-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const PROJECT_ID = "00000000-0000-4000-8000-0000000000a1";
const list = vi.hoisted(() => vi.fn());
vi.mock("@/lib/services/data-table.client", () => ({
  dataTableService: { list },
}));
vi.mock("@/app/components/project-scope/use-scope-projects", () => ({
  useSelectedScopeProject: (id: string | null) =>
    id ? { id, name: "Launch", logo: null, closed: false } : null,
}));
vi.mock("./table-create-dialog", () => ({ TableCreateDialog: () => null }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/lib/auth/auth.client", () => ({
  useSession: () => ({ data: { session: { activeOrganizationId: "org" } } }),
}));
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
  useFormatter: () => ({ dateTime: () => "date" }),
}));

import { TablesPage } from "./tables-page";

function summary(title: string): DataTableSummary {
  return {
    id: `00000000-0000-4000-8000-${title.padStart(12, "0")}`,
    workspaceId: "00000000-0000-4000-8000-0000000000ff",
    projectId: PROJECT_ID,
    title,
    description: "",
    createdBy: "user",
    version: 1,
    archivedAt: null,
    createdAt: new Date("2026-12-01T10:00:00Z"),
    updatedAt: new Date("2026-12-08T10:00:00Z"),
    columnCount: 1,
  };
}

beforeEach(() => {
  list.mockReset();
  list.mockImplementation(async (query: { cursor?: string }) => ({
    items: [summary(query.cursor ? "2" : "1")],
    nextCursor: query.cursor ? null : "c1",
  }));
});
afterEach(cleanup);

it("lists one Project's tables and leaves its cursor behind when the filter clears", async () => {
  const user = userEvent.setup();
  render(
    <NuqsTestingAdapter hasMemory searchParams={`?projectId=${PROJECT_ID}`}>
      <QueryClientProvider client={new QueryClient()}>
        <TablesPage />
      </QueryClientProvider>
    </NuqsTestingAdapter>,
  );

  await screen.findByText("Launch");
  await waitFor(() =>
    expect(list).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: PROJECT_ID, cursor: undefined }),
    ),
  );
  await user.click(await screen.findByRole("button", { name: "nextPage" }));
  await waitFor(() =>
    expect(list).toHaveBeenLastCalledWith(
      expect.objectContaining({ projectId: PROJECT_ID, cursor: "c1" }),
    ),
  );

  await user.click(screen.getByRole("button", { name: "project.showAll" }));
  await waitFor(() =>
    expect(list).toHaveBeenLastCalledWith(
      expect.objectContaining({ projectId: undefined, cursor: undefined }),
    ),
  );
  expect(screen.queryByText("Launch")).toBeNull();
});
