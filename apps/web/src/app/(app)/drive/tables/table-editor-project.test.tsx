import type { DataTable } from "@sokosumi/core-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const s = vi.hoisted(() => ({
  get: vi.fn(),
  query: vi.fn(),
  history: vi.fn(),
  agents: vi.fn(),
  projects: vi.fn(),
  update: vi.fn(),
  selected: vi.fn(),
}));
vi.mock("@/lib/services/data-table.client", () => ({
  dataTableService: {
    get: s.get,
    query: s.query,
    history: s.history,
    agents: s.agents,
    projects: s.projects,
    update: s.update,
  },
}));
vi.mock("@/app/components/project-scope/use-scope-projects", () => ({
  useSelectedScopeProject: s.selected,
}));
vi.mock("@/lib/auth/auth.client", () => ({
  useSession: () => ({ data: { session: { activeOrganizationId: "org" } } }),
}));
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
  useFormatter: () => ({ dateTime: () => "date", number: String }),
}));

import { TableEditor } from "./table-editor";

const launch = "00000000-0000-4000-8000-0000000000a1";
const closed = "00000000-0000-4000-8000-0000000000a2";
const table = {
  id: "00000000-0000-4000-8000-000000000009",
  workspaceId: "00000000-0000-4000-8000-0000000000ff",
  projectId: null,
  title: "Leads",
  description: "",
  createdBy: "user",
  version: 3,
  archivedAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  columns: [
    {
      id: "00000000-0000-4000-8000-000000000001",
      name: "Company",
      type: "text",
      description: "",
      options: [],
      version: 1,
      position: 0,
      width: null,
      wrap: null,
    },
  ],
  views: [],
} as unknown as DataTable;

function renderEditor() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <NuqsTestingAdapter>
      <QueryClientProvider client={client}>
        <TableEditor id={table.id} />
      </QueryClientProvider>
    </NuqsTestingAdapter>,
  );
}

async function openProjectDialog() {
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "tableMenu" }));
  await user.click(
    await screen.findByRole("menuitem", { name: "project.menu" }),
  );
  return screen.findByLabelText("project.label");
}

beforeEach(() => {
  for (const mock of Object.values(s)) mock.mockReset();
  s.get.mockResolvedValue(table);
  s.query.mockResolvedValue({ rows: [], nextCursor: null, total: 0 });
  s.history.mockResolvedValue({ items: [], nextCursor: null });
  s.agents.mockResolvedValue({ coworkers: [], bot: null });
  s.projects.mockResolvedValue([
    { id: launch, name: "Launch", closedAt: null },
    { id: closed, name: "Old", closedAt: new Date() },
  ]);
  s.update.mockResolvedValue({ ...table, projectId: launch, version: 4 });
  s.selected.mockReturnValue(null);
});
afterEach(cleanup);

it("puts the table on an open project from the table menu", async () => {
  renderEditor();
  const select = await openProjectDialog();
  await screen.findByRole("option", { name: "Launch" });
  // A closed project takes no new tables.
  expect(screen.queryByRole("option", { name: "Old" })).toBeNull();

  fireEvent.change(select, { target: { value: launch } });
  fireEvent.click(screen.getByRole("button", { name: "save" }));

  await waitFor(() => expect(s.update).toHaveBeenCalledTimes(1));
  expect(s.update).toHaveBeenCalledWith(
    table.id,
    expect.objectContaining({ version: 3, projectId: launch }),
  );
});

it("takes the table off its project with No project, and links to it", async () => {
  s.get.mockResolvedValue({ ...table, projectId: launch });
  s.selected.mockReturnValue({
    id: launch,
    name: "Launch",
    logo: null,
    closed: false,
  });
  renderEditor();
  const chip = await screen.findByRole("link", { name: "Launch" });
  expect(chip.getAttribute("href")).toBe(`/projects/${launch}`);

  const select = await openProjectDialog();
  expect((select as HTMLSelectElement).value).toBe(launch);
  expect(
    screen
      .getByRole("link", { name: 'project.open {"name":"Launch"}' })
      .getAttribute("href"),
  ).toBe(`/projects/${launch}`);

  fireEvent.change(select, { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "save" }));

  await waitFor(() =>
    expect(s.update).toHaveBeenCalledWith(
      table.id,
      expect.objectContaining({ projectId: null }),
    ),
  );
});

it("closes without a write when the project did not change", async () => {
  renderEditor();
  await openProjectDialog();
  fireEvent.click(screen.getByRole("button", { name: "save" }));

  await waitFor(() =>
    expect(screen.queryByLabelText("project.label")).toBeNull(),
  );
  expect(s.update).not.toHaveBeenCalled();
});
