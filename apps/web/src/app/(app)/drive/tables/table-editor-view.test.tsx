import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { afterEach, expect, it, vi } from "vitest";

const service = vi.hoisted(() => ({
  get: vi.fn(),
  query: vi.fn(),
  view: vi.fn(),
}));
vi.mock("@/lib/services/data-table.client", () => ({
  dataTableService: service,
}));
vi.mock("@/lib/auth/auth.client", () => ({
  useSession: () => ({ data: { session: { activeOrganizationId: "org" } } }),
}));
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
  useFormatter: () => ({ dateTime: () => "date" }),
}));

import { TableEditor } from "./table-editor";

afterEach(cleanup);

function renderEditor() {
  service.get.mockResolvedValue({
    id: "table-1",
    title: "Leads",
    version: 1,
    workspaceId: "org",
    archivedAt: null,
    columns: [{ id: "score", name: "Score", type: "number" }],
    views: [],
  });
  service.query.mockResolvedValue({ rows: [], total: 0, nextCursor: null });
  service.view.mockReset().mockResolvedValue({ id: "view-1", version: 1 });
  render(
    <NuqsTestingAdapter>
      <QueryClientProvider client={new QueryClient()}>
        <TableEditor id="table-1" />
      </QueryClientProvider>
    </NuqsTestingAdapter>,
  );
  return userEvent.setup();
}

it("saves a view with the filter set from a column, value included", async () => {
  const user = renderEditor();

  await user.click(await screen.findByRole("button", { name: "columnMenu" }));
  await user.click(
    screen.getByRole("menuitem", { name: "sheet.filterEllipsis" }),
  );
  await user.selectOptions(
    screen.getByRole("combobox", { name: "sheet.operator" }),
    "gt",
  );
  await user.type(screen.getByRole("textbox", { name: "sheet.value" }), "70");
  await user.click(screen.getByRole("button", { name: "sheet.apply" }));

  await user.click(screen.getByRole("button", { name: "tableMenu" }));
  await user.click(screen.getByRole("menuitem", { name: "configureView" }));
  await user.type(screen.getByLabelText("viewName"), "Top leads");
  await user.click(screen.getByRole("button", { name: "save" }));

  await waitFor(() => expect(service.view).toHaveBeenCalled());
  expect(service.view.mock.calls[0][1].definition.filters).toEqual([
    { columnId: "score", operator: "gt", value: 70 },
  ]);
});

it("saves a view with the filter typed in View settings", async () => {
  const user = renderEditor();
  await user.click(await screen.findByRole("button", { name: "tableMenu" }));
  await user.click(screen.getByRole("menuitem", { name: "configureView" }));
  await user.type(screen.getByLabelText("viewName"), "High");
  await user.selectOptions(screen.getByLabelText("filter"), "score");
  await user.selectOptions(
    screen.getByRole("combobox", { name: "operator" }),
    "equals",
  );
  await user.type(screen.getByRole("textbox", { name: "filterValue" }), "70");
  await user.click(screen.getByRole("button", { name: "save" }));

  await waitFor(() => expect(service.view).toHaveBeenCalled());
  expect(service.view.mock.calls[0][1].definition.filters).toEqual([
    { columnId: "score", operator: "equals", value: 70 },
  ]);
});

it("keeps a range's numbers when the View settings value field is tabbed through", async () => {
  const user = renderEditor();
  for (const [operator, value] of [
    ["gt", "70"],
    ["lt", "90"],
  ]) {
    await user.click(await screen.findByRole("button", { name: "columnMenu" }));
    await user.click(
      screen.getByRole("menuitem", { name: "sheet.filterEllipsis" }),
    );
    await user.selectOptions(
      screen.getByRole("combobox", { name: "sheet.operator" }),
      operator,
    );
    await user.clear(screen.getByRole("textbox", { name: "sheet.value" }));
    await user.type(
      screen.getByRole("textbox", { name: "sheet.value" }),
      value,
    );
    await user.click(screen.getByRole("button", { name: "sheet.apply" }));
  }

  await user.click(screen.getByRole("button", { name: "tableMenu" }));
  await user.click(screen.getByRole("menuitem", { name: "configureView" }));
  await user.type(screen.getByLabelText("viewName"), "Band");
  await user.click(screen.getByRole("textbox", { name: "filterValue" }));
  await user.tab();
  await user.click(screen.getByRole("button", { name: "save" }));

  await waitFor(() => expect(service.view).toHaveBeenCalled());
  expect(service.view.mock.calls[0][1].definition.filters).toEqual([
    { columnId: "score", operator: "gt", value: 70 },
    { columnId: "score", operator: "lt", value: 90 },
  ]);
});

it("saves nothing when the View settings value is not a number", async () => {
  const user = renderEditor();
  await user.click(await screen.findByRole("button", { name: "tableMenu" }));
  await user.click(screen.getByRole("menuitem", { name: "configureView" }));
  await user.type(screen.getByLabelText("viewName"), "Broken");
  await user.selectOptions(screen.getByLabelText("filter"), "score");
  await user.selectOptions(
    screen.getByRole("combobox", { name: "operator" }),
    "equals",
  );
  const field = screen.getByRole("textbox", { name: "filterValue" });
  await user.type(field, "70");
  await user.tab();
  await user.clear(field);
  await user.type(field, "abc");
  await user.click(screen.getByRole("button", { name: "save" }));

  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(service.view).not.toHaveBeenCalled();
});
