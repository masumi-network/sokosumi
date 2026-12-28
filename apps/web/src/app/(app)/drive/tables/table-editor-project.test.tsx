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
  update: vi.fn(),
}));
vi.mock("@/lib/services/data-table.client", () => ({
  dataTableService: {
    get: s.get,
    query: s.query,
    history: s.history,
    agents: s.agents,
    update: s.update,
  },
}));
const LAUNCH = "00000000-0000-4000-8000-0000000000a1";
const SPRING = "00000000-0000-4000-8000-0000000000a2";
const NAMES: Record<string, string> = {
  [LAUNCH]: "Launch",
  [SPRING]: "Spring",
};
vi.mock("@/app/components/project-scope/use-scope-projects", () => ({
  useSelectedScopeProject: (id: string | null) =>
    id ? { id, name: NAMES[id], logo: null, closed: false } : null,
}));
// The menu's own list and search are tested with it; here it only picks.
vi.mock("@/app/components/project-scope/project-scope-menu", () => ({
  ProjectScopeMenu: ({
    onSelect,
    excludeCmo,
  }: {
    onSelect: (id: string) => void;
    excludeCmo?: boolean;
  }) => (
    <div data-exclude-cmo={String(excludeCmo)} data-testid="project-menu">
      {Object.entries(NAMES).map(([id, name]) => (
        <button key={id} type="button" onClick={() => onSelect(id)}>
          {name}
        </button>
      ))}
    </div>
  ),
}));
vi.mock("@/lib/auth/auth.client", () => ({
  useSession: () => ({
    data: { session: { activeOrganizationId: "org" }, user: { id: "user" } },
  }),
}));
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
  useFormatter: () => ({ dateTime: () => "date", number: String }),
}));

import { TableEditor } from "./table-editor";

const TABLE_ID = "00000000-0000-4000-8000-000000000009";
const table: DataTable = {
  id: TABLE_ID,
  workspaceId: "00000000-0000-4000-8000-0000000000ff",
  projectId: null,
  title: "Leads",
  description: "",
  createdBy: "user",
  version: 3,
  archivedAt: null,
  createdAt: new Date("2026-12-01T10:00:00Z"),
  updatedAt: new Date("2026-12-08T10:00:00Z"),
  columns: [
    {
      id: "00000000-0000-4000-8000-000000000001",
      tableId: TABLE_ID,
      name: "Company",
      type: "text",
      description: "",
      options: [],
      version: 1,
      position: 0,
      width: null,
      wrap: null,
      defaultValue: null,
    },
  ],
  views: [],
};

function renderEditor() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <NuqsTestingAdapter>
      <QueryClientProvider client={client}>
        <TableEditor id={TABLE_ID} />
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
  return screen.findByTestId("project-menu");
}

beforeEach(() => {
  for (const mock of Object.values(s)) mock.mockReset();
  s.get.mockResolvedValue(table);
  s.query.mockResolvedValue({ rows: [], nextCursor: null, total: 0 });
  s.history.mockResolvedValue({ items: [], nextCursor: null });
  s.agents.mockResolvedValue({ coworkers: [], bot: null });
  s.update.mockResolvedValue({ ...table, projectId: LAUNCH, version: 4 });
});
afterEach(cleanup);

it("puts the table on a project picked from the searchable list, CMO left out", async () => {
  renderEditor();
  const menu = await openProjectDialog();
  expect(menu.dataset.excludeCmo).toBe("true");
  expect(screen.getByRole("status").textContent).toBe("project.none");

  fireEvent.click(screen.getByRole("button", { name: "Launch" }));
  expect(screen.getByRole("status").textContent).toBe(
    'project.chosen {"name":"Launch"}',
  );
  fireEvent.click(screen.getByRole("button", { name: "save" }));

  await waitFor(() => expect(s.update).toHaveBeenCalledTimes(1));
  expect(s.update).toHaveBeenCalledWith(
    TABLE_ID,
    expect.objectContaining({ version: 3, projectId: LAUNCH }),
  );
});

it("takes the table off its project, and links there for phones", async () => {
  s.get.mockResolvedValue({ ...table, projectId: LAUNCH });
  renderEditor();
  const chip = await screen.findByRole("link", { name: "Launch" });
  expect(chip.getAttribute("href")).toBe(`/projects/${LAUNCH}`);

  await openProjectDialog();
  expect(
    screen
      .getByRole("link", { name: 'project.open {"name":"Launch"}' })
      .getAttribute("href"),
  ).toBe(`/projects/${LAUNCH}`);
  fireEvent.click(screen.getByRole("button", { name: "project.clear" }));
  fireEvent.click(screen.getByRole("button", { name: "save" }));

  await waitFor(() =>
    expect(s.update).toHaveBeenCalledWith(
      TABLE_ID,
      expect.objectContaining({ projectId: null }),
    ),
  );
});

it("sends the version the dialog opened on, so a newer move is refused, not undone", async () => {
  renderEditor();
  await openProjectDialog();
  // Someone else moves the table to Spring while the dialog is open.
  s.get.mockResolvedValue({ ...table, projectId: SPRING, version: 7 });
  await waitFor(() => expect(s.get.mock.calls.length).toBeGreaterThan(1), {
    timeout: 7000,
  });

  fireEvent.click(screen.getByRole("button", { name: "Launch" }));
  fireEvent.click(screen.getByRole("button", { name: "save" }));
  await waitFor(() => expect(s.update).toHaveBeenCalledTimes(1));
  expect(s.update).toHaveBeenCalledWith(
    TABLE_ID,
    expect.objectContaining({ version: 3, projectId: LAUNCH }),
  );
}, 10_000);

it("closes without a write when the project did not change", async () => {
  renderEditor();
  await openProjectDialog();
  fireEvent.click(screen.getByRole("button", { name: "save" }));

  await waitFor(() => expect(screen.queryByTestId("project-menu")).toBeNull());
  expect(s.update).not.toHaveBeenCalled();
});
