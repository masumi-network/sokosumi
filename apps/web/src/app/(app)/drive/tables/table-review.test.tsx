import type { TableColumn, TableRow, TableView } from "@sokosumi/core-client";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TableCell } from "@/app/drive/tables/table-cell";
import { TableColumnDialog } from "@/app/drive/tables/table-column-dialog";
import { TableCreateDialog } from "@/app/drive/tables/table-create-dialog";
import { TableEditor } from "@/app/drive/tables/table-editor";
import { TableList } from "@/app/drive/tables/table-list";

const f = vi.hoisted(() => {
  const column = {
    id: "00000000-0000-4000-8000-000000000001",
    tableId: "00000000-0000-4000-8000-000000000002",
    name: "Company",
    description: "",
    type: "text" as const,
    options: [],
    position: 0,
    version: 1,
    width: null,
    wrap: null,
  };
  const row = {
    id: "00000000-0000-4000-8000-000000000003",
    tableId: column.tableId,
    values: { [column.id]: "Original" },
    evidence: {},
    version: 1,
    archivedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  return {
    column,
    columns: [column] as TableColumn[],
    tableVersion: 1,
    tableArchived: null as Date | null,
    row,
    shown: [row] as TableRow[],
    enrich: vi.fn(),
    batch: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    get: vi.fn(),
    view: vi.fn(),
    query: vi.fn(),
    invalidate: vi.fn(async () => {}),
    setQueryData: vi.fn(),
    cancelQueries: vi.fn(),
    rowsPoll: (): number | false => 0,
    toastError: vi.fn(),
    push: vi.fn(),
    views: [] as TableView[],
    rowsKey: [] as unknown[],
    score: {
      id: "00000000-0000-4000-8000-000000000005",
      tableId: "00000000-0000-4000-8000-000000000002",
      name: "Score",
      description: "",
      type: "number" as const,
      options: [],
      position: 1,
      version: 1,
      width: null,
      wrap: null,
    },
  };
});
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
  useFormatter: () => ({ dateTime: () => "date" }),
}));
vi.mock("sonner", () => ({
  toast: { error: f.toastError, success: vi.fn() },
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: f.push }) }));
vi.mock("nuqs", async () => {
  const { useState } = await import("react");
  return { useQueryState: () => useState(null) };
});
vi.mock("@/lib/auth/auth.client", () => ({
  useSession: () => ({ data: { session: { activeOrganizationId: null } } }),
}));
vi.mock("@tanstack/react-query", () => ({
  keepPreviousData: vi.fn(),
  useQueryClient: () => ({
    invalidateQueries: f.invalidate,
    setQueryData: f.setQueryData,
    cancelQueries: f.cancelQueries,
    setQueriesData: vi.fn(),
    getQueriesData: () => [],
  }),
  useQuery: ({
    queryKey,
    refetchInterval,
  }: {
    queryKey: string[];
    refetchInterval?: () => number | false;
  }) => {
    if (queryKey[0] === "table-rows") {
      f.rowsKey = queryKey;
      if (refetchInterval) f.rowsPoll = refetchInterval;
    }
    return {
      isPending: false,
      error: null,
      refetch: vi.fn(),
      data:
        queryKey[0] === "data-table"
          ? {
              id: f.column.tableId,
              workspaceId: "ws",
              title: "Fixture table",
              description: "",
              version: f.tableVersion,
              columns: f.columns,
              views: f.views,
              archivedAt: f.tableArchived,
            }
          : queryKey[0] === "table-rows"
            ? { rows: f.shown, nextCursor: null }
            : queryKey[0] === "table-agent-options"
              ? {
                  bot: {
                    id: "00000000-0000-4000-8000-000000000004",
                    name: "Bot",
                  },
                  coworkers: [],
                }
              : queryKey[0] === "table-project-options"
                ? []
                : { items: [] },
    };
  },
}));
vi.mock("@/lib/services/data-table.client", () => ({
  dataTableService: {
    enrich: f.enrich,
    batch: f.batch,
    create: f.create,
    update: f.update,
    projects: vi.fn(),
    get: (...args: unknown[]) => f.get(...args),
    view: (...args: unknown[]) => f.view(...args),
    query: (...args: unknown[]) => f.query(...args),
    history: vi.fn(),
    agents: vi.fn(),
    list: vi.fn(),
  },
}));
/** A click selects a cell; a double click swaps in the editor. */
function openCell() {
  fireEvent.doubleClick(screen.getAllByRole("gridcell")[0]);
  return screen.getByRole("textbox", { name: "Company" });
}
beforeEach(() => {
  vi.resetAllMocks();
  f.shown = [f.row];
  f.columns = [f.column];
  f.tableVersion = 1;
  f.tableArchived = null;
  f.views = [];
  f.invalidate.mockImplementation(async () => {});
});
afterEach(cleanup);
it("F6: invalid enrichment stays editable without sending an invalid request", async () => {
  f.enrich.mockRejectedValue(new Error("Choose one agent"));
  render(<TableEditor id={f.column.tableId} />);
  fireEvent.click(screen.getByRole("checkbox", { name: "selectRow" }));
  fireEvent.click(screen.getByRole("button", { name: "askAgent" }));
  fireEvent.change(screen.getByLabelText("instruction"), {
    target: { value: "Find price" },
  });
  fireEvent.click(screen.getByRole("button", { name: "createTask" }));
  await waitFor(() =>
    expect(screen.getAllByRole("alert")[0]).toHaveTextContent(
      "enrichmentRequired",
    ),
  );
  expect(f.enrich).not.toHaveBeenCalled();
  await waitFor(() =>
    expect(screen.getByLabelText("instruction")).not.toBeDisabled(),
  );
  expect(screen.getByLabelText("agent")).not.toBeDisabled();
  expect(screen.getByRole("checkbox", { name: "Company" })).not.toBeDisabled();
});
it("F4: add-row lost-ack retry preserves the exact request", async () => {
  f.batch
    .mockRejectedValueOnce(new Error("network lost acknowledgement"))
    .mockResolvedValue({ rows: [] });
  render(<TableEditor id={f.column.tableId} />);
  fireEvent.click(screen.getByRole("button", { name: "addRow" }));
  await waitFor(() =>
    expect(screen.getByRole("alert")).toHaveTextContent("network lost"),
  );
  fireEvent.click(screen.getByRole("button", { name: "retry" }));
  await waitFor(() => expect(f.batch).toHaveBeenCalledTimes(2));
  expect(f.batch.mock.calls[0][1]).toEqual(f.batch.mock.calls[1][1]);
});
it("F4: unresolved add-row blocks view navigation", async () => {
  f.batch.mockRejectedValueOnce(new TypeError("network lost acknowledgement"));
  render(<TableEditor id={f.column.tableId} />);
  fireEvent.click(screen.getByRole("button", { name: "addRow" }));
  await waitFor(() =>
    expect(screen.getByRole("alert")).toHaveTextContent("network lost"),
  );
  fireEvent.change(screen.getByLabelText("view"), { target: { value: "" } });
  expect(screen.getByRole("alert")).toHaveTextContent("errors.unresolved");
  expect(f.batch).toHaveBeenCalledOnce();
});
it("F4: definitive cell rejection does not leave the cell retry-locked", async () => {
  f.batch.mockRejectedValueOnce({ error: "Forbidden", message: "Rejected" });
  render(<TableEditor id={f.column.tableId} />);
  const cell = openCell();
  fireEvent.focus(cell);
  fireEvent.change(cell, { target: { value: "Rejected edit" } });
  fireEvent.blur(cell);
  await waitFor(() =>
    expect(
      screen
        .getAllByRole("alert")
        .map((item) => item.textContent)
        .join(" "),
    ).toContain("errors.cellNotSaved"),
  );
  expect(cell).not.toBeDisabled();
  expect(screen.getByRole("button", { name: "retry" })).toBeInTheDocument();
});
it("F4: workspace rejection does not clear an unrelated cell retry", async () => {
  f.batch
    .mockRejectedValueOnce(new TypeError("cell lost acknowledgement"))
    .mockRejectedValueOnce({ error: "Forbidden", message: "Archive rejected" });
  render(<TableEditor id={f.column.tableId} />);
  const cell = openCell();
  fireEvent.focus(cell);
  fireEvent.change(cell, { target: { value: "Pending cell" } });
  fireEvent.blur(cell);
  await waitFor(() =>
    expect(screen.getByRole("alert")).toHaveTextContent("cell lost"),
  );
  fireEvent.click(screen.getByRole("checkbox", { name: "selectRow" }));
  fireEvent.click(screen.getByRole("button", { name: "archiveRows" }));
  await waitFor(() =>
    expect(
      screen
        .getAllByRole("alert")
        .map((item) => item.textContent)
        .join(" "),
    ).toContain("errors.archiveRows"),
  );
  f.batch.mockResolvedValueOnce({ rows: [] });
  fireEvent.click(screen.getByRole("button", { name: "addRow" }));
  await waitFor(() => expect(f.batch).toHaveBeenCalledTimes(3));
  expect(f.batch.mock.calls[2][1]).toMatchObject({ insert: [{ values: {} }] });
  expect(screen.getByRole("button", { name: "retry" })).toBeInTheDocument();
});
it("F2: polling row removal pins the edited row and preserves its original version", async () => {
  f.batch.mockResolvedValue({ rows: [] });
  const { rerender } = render(<TableEditor id={f.column.tableId} />);
  const cell = openCell();
  fireEvent.focus(cell);
  fireEvent.change(cell, { target: { value: "Unsaved draft" } });
  expect(cell).toHaveValue("Unsaved draft");
  f.shown = [];
  rerender(<TableEditor id={f.column.tableId} />);
  expect(screen.getByRole("textbox", { name: "Company" })).toHaveValue(
    "Unsaved draft",
  );
  f.shown = [{ ...f.row, version: 2 }];
  rerender(<TableEditor id={f.column.tableId} />);
  expect(screen.getByRole("textbox", { name: "Company" })).toHaveValue(
    "Unsaved draft",
  );
  expect(f.batch).not.toHaveBeenCalled();
  fireEvent.blur(screen.getByRole("textbox", { name: "Company" }));
  await waitFor(() => expect(f.batch).toHaveBeenCalledOnce());
  expect(f.batch.mock.calls[0][1].patch[0].version).toBe(1);
});
it("F11: typing after Escape starts another edit", async () => {
  const save = vi.fn();
  render(
    <table>
      <tbody>
        <tr>
          <TableCell
            id="cell"
            active={false}
            tabbable
            onActivate={() => {}}
            onNavigate={() => false}
            column={f.column}
            row={f.row}
            disabled={false}
            onSave={save}
            onHistory={() => {}}
          />
        </tr>
      </tbody>
    </table>,
  );
  const cell = openCell();
  fireEvent.focus(cell);
  fireEvent.change(cell, { target: { value: "Cancelled" } });
  fireEvent.keyDown(cell, { key: "Escape" });
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  const next = openCell();
  expect(next).toHaveValue("Original");
  fireEvent.change(next, { target: { value: "New edit" } });
  await act(async () => fireEvent.blur(next));
  expect(save).toHaveBeenCalledWith(1, "New edit");
});
it("F11: IME composition keys do not submit or cancel the draft", () => {
  const save = vi.fn();
  render(
    <table>
      <tbody>
        <tr>
          <TableCell
            id="cell"
            active={false}
            tabbable
            onActivate={() => {}}
            onNavigate={() => false}
            column={f.column}
            row={f.row}
            disabled={false}
            onSave={save}
            onHistory={() => {}}
          />
        </tr>
      </tbody>
    </table>,
  );
  const cell = openCell();
  fireEvent.focus(cell);
  fireEvent.change(cell, { target: { value: "日本" } });
  fireEvent.keyDown(cell, { key: "Enter", keyCode: 229 });
  fireEvent.keyDown(cell, { key: "Escape", keyCode: 229 });
  expect(cell).toHaveValue("日本");
  expect(save).not.toHaveBeenCalled();
});
it("F3: legal large CSV is byte-bounded and retries the same chunk", async () => {
  f.create.mockResolvedValue({ id: f.column.tableId });
  f.batch
    .mockRejectedValueOnce(new Error("Lost acknowledgement"))
    .mockImplementation(async (_id, body) => {
      expect(
        new TextEncoder().encode(JSON.stringify(body)).byteLength,
      ).toBeLessThan(1000000);
      return { rows: [] };
    });
  render(<TableCreateDialog workspaceId={null} />);
  fireEvent.click(screen.getByRole("button", { name: "newTable" }));
  fireEvent.change(screen.getByLabelText("title"), {
    target: { value: "CSV" },
  });
  const csv =
    "Notes\n" + Array.from({ length: 60 }, () => "x".repeat(20000)).join("\n");
  const file = { size: csv.length, text: async () => csv };
  fireEvent.change(screen.getByLabelText("importCsv"), {
    target: { files: [file] },
  });
  await waitFor(() =>
    expect(screen.getByLabelText("type")).toBeInTheDocument(),
  );
  fireEvent.change(screen.getByLabelText("type"), {
    target: { value: "long_text" },
  });
  fireEvent.click(screen.getByRole("button", { name: "create" }));
  await waitFor(() =>
    expect(screen.getByRole("alert")).toHaveTextContent("Lost acknowledgement"),
  );
  expect(f.create).toHaveBeenCalledOnce();
  expect(f.push).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "retry" }));
  await waitFor(() =>
    expect(f.push).toHaveBeenCalledWith(`/drive/tables/${f.column.tableId}`),
  );
  expect(f.batch.mock.calls[0]).toEqual(f.batch.mock.calls[1]);
  expect(
    f.batch.mock.calls
      .slice(1)
      .reduce((n, call) => n + call[1].insert.length, 0),
  ).toBe(60);
});
it("CSV import presets Number for numeric columns and lets people override it", async () => {
  render(<TableCreateDialog workspaceId={null} />);
  fireEvent.click(screen.getByRole("button", { name: "newTable" }));
  const csv = "month,revenue,zip\nJan,1200,01234\nFeb,,02345\nMar,1900.5,03456";
  fireEvent.change(screen.getByLabelText("importCsv"), {
    target: { files: [{ size: csv.length, text: async () => csv }] },
  });
  await waitFor(() => expect(screen.getAllByLabelText("type")).toHaveLength(3));
  const [month, revenue, zip] = screen.getAllByLabelText("type");
  expect(month).toHaveValue("text");
  expect(zip).toHaveValue("text");
  expect(revenue).toHaveValue("number");
  expect(revenue).toHaveAccessibleDescription("numberGuess");
  fireEvent.change(revenue, { target: { value: "text" } });
  expect(revenue).toHaveValue("text");
  expect(screen.queryByText("numberGuess")).not.toBeInTheDocument();
});
it("CSV import keeps a tiny decimal as text and imports guessed numbers as numbers", async () => {
  f.create.mockResolvedValue({ id: f.column.tableId });
  f.batch.mockResolvedValue({ rows: [] });
  render(<TableCreateDialog workspaceId={null} />);
  fireEvent.click(screen.getByRole("button", { name: "newTable" }));
  fireEvent.change(screen.getByLabelText("title"), {
    target: { value: "Amounts" },
  });
  const tiny = `0.${"0".repeat(323)}1`;
  const csv = `amount,count\n${tiny},5\n,7`;
  fireEvent.change(screen.getByLabelText("importCsv"), {
    target: { files: [{ size: csv.length, text: async () => csv }] },
  });
  await waitFor(() => expect(screen.getAllByLabelText("type")).toHaveLength(2));
  const [amount, count] = screen.getAllByLabelText("type");
  expect(amount).toHaveValue("text");
  expect(count).toHaveValue("number");
  fireEvent.click(screen.getByRole("button", { name: "create" }));
  await waitFor(() => expect(f.batch).toHaveBeenCalledOnce());
  const [amountId, countId] = f.create.mock.calls[0][0].columns.map(
    (column: { id: string }) => column.id,
  );
  expect(f.batch.mock.calls[0][1].insert).toEqual([
    { values: { [amountId]: tiny, [countId]: 5 }, evidence: {} },
    { values: { [amountId]: null, [countId]: 7 }, evidence: {} },
  ]);
});
it("F3: definitive create rejection releases the create attempt", async () => {
  f.create.mockRejectedValueOnce({ error: "Forbidden", message: "Rejected" });
  render(<TableCreateDialog workspaceId={null} />);
  fireEvent.click(screen.getByRole("button", { name: "newTable" }));
  fireEvent.change(screen.getByLabelText("title"), {
    target: { value: "Rejected table" },
  });
  fireEvent.click(screen.getByRole("button", { name: "create" }));
  await waitFor(() =>
    expect(screen.getByRole("alert")).toHaveTextContent("errors.forbidden"),
  );
  expect(screen.getByLabelText("title")).not.toBeDisabled();
  expect(f.create).toHaveBeenCalledOnce();
});
it("F3: uncertain create keeps its key for a retry", async () => {
  f.create
    .mockRejectedValueOnce(new TypeError("network lost acknowledgement"))
    .mockResolvedValueOnce({ id: f.column.tableId });
  render(<TableCreateDialog workspaceId={null} />);
  fireEvent.click(screen.getByRole("button", { name: "newTable" }));
  fireEvent.change(screen.getByLabelText("title"), {
    target: { value: "Retry table" },
  });
  fireEvent.click(screen.getByRole("button", { name: "create" }));
  await waitFor(() =>
    expect(screen.getByRole("alert")).toHaveTextContent("network lost"),
  );
  expect(screen.getByLabelText("title")).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "create" }));
  await waitFor(() => expect(f.push).toHaveBeenCalled());
  expect(f.create.mock.calls[0][0].key).toBe(f.create.mock.calls[1][0].key);
});
it.each([
  { type: "date", partial: "2", complete: "2026-09-18" },
  { type: "number", partial: "-", complete: "-2" },
  { type: "checkbox", partial: "t", complete: "true" },
])(
  "F7: $type filters retain partial input until blur",
  ({ type, partial, complete }) => {
    Object.assign(f.column, { type });
    try {
      render(<TableEditor id={f.column.tableId} />);
      fireEvent.click(screen.getByRole("button", { name: "configureView" }));
      fireEvent.change(screen.getByLabelText("filter"), {
        target: { value: f.column.id },
      });
      fireEvent.change(screen.getByLabelText("operator"), {
        target: { value: "equals" },
      });
      const value = screen.getByLabelText("filterValue");
      fireEvent.change(value, { target: { value: partial } });
      expect(value).toHaveValue(partial);
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      fireEvent.change(value, { target: { value: complete } });
      fireEvent.blur(value);
      expect(value).toHaveValue(complete);
    } finally {
      Object.assign(f.column, { type: "text" });
    }
  },
);

it.each(["UnprocessableEntity", "Forbidden"])(
  "F6: releases fields after definitive %s rejection",
  async (error) => {
    f.enrich
      .mockRejectedValueOnce({ error, message: "Rejected" })
      .mockResolvedValue({ taskId: "task" });
    render(<TableEditor id={f.column.tableId} />);
    fireEvent.click(screen.getByRole("checkbox", { name: "selectRow" }));
    fireEvent.click(screen.getByRole("button", { name: "askAgent" }));
    fireEvent.change(screen.getByLabelText("instruction"), {
      target: { value: "Find pricing" },
    });
    fireEvent.change(screen.getByLabelText("agent"), {
      target: { value: "bot:00000000-0000-4000-8000-000000000004" },
    });
    fireEvent.click(screen.getByRole("checkbox", { name: "Company" }));
    fireEvent.click(screen.getByRole("button", { name: "createTask" }));
    await waitFor(() => expect(f.enrich).toHaveBeenCalledOnce());
    await waitFor(() =>
      expect(screen.getByLabelText("instruction")).not.toBeDisabled(),
    );
    expect(screen.getByLabelText("agent")).not.toBeDisabled();
    fireEvent.change(screen.getByLabelText("instruction"), {
      target: { value: "Corrected pricing" },
    });
    fireEvent.click(screen.getByRole("button", { name: "createTask" }));
    await waitFor(() => expect(f.enrich).toHaveBeenCalledTimes(2));
    expect(f.enrich.mock.calls[1][1].prompt).toBe("Corrected pricing");
    expect(f.enrich.mock.calls[1][1].key).not.toBe(
      f.enrich.mock.calls[0][1].key,
    );
  },
);
it("F6: ambiguous enrichment errors retain the exact request", async () => {
  f.enrich
    .mockRejectedValueOnce(new TypeError("network"))
    .mockResolvedValue({ taskId: "task" });
  render(<TableEditor id={f.column.tableId} />);
  fireEvent.click(screen.getByRole("checkbox", { name: "selectRow" }));
  fireEvent.click(screen.getByRole("button", { name: "askAgent" }));
  fireEvent.change(screen.getByLabelText("instruction"), {
    target: { value: "Find pricing" },
  });
  fireEvent.change(screen.getByLabelText("agent"), {
    target: { value: "bot:00000000-0000-4000-8000-000000000004" },
  });
  fireEvent.click(screen.getByRole("checkbox", { name: "Company" }));
  fireEvent.click(screen.getByRole("button", { name: "createTask" }));
  await waitFor(() =>
    expect(screen.getAllByRole("alert")[0]).toHaveTextContent("network"),
  );
  expect(screen.getByLabelText("instruction")).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "createTask" }));
  await waitFor(() => expect(f.enrich).toHaveBeenCalledTimes(2));
  expect(f.enrich.mock.calls[0]).toEqual(f.enrich.mock.calls[1]);
});
it("F2: canceling deliberate view navigation keeps the draft", () => {
  const confirm = vi.fn().mockReturnValue(false);
  vi.stubGlobal("confirm", confirm);
  render(<TableEditor id={f.column.tableId} />);
  const input = openCell();
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value: "Keep draft" } });
  fireEvent.change(screen.getByLabelText("view"), { target: { value: "" } });
  expect(confirm).toHaveBeenCalled();
  expect(input).toHaveValue("Keep draft");
  vi.unstubAllGlobals();
});
it("F4: resolved view navigation invokes the view callback", async () => {
  f.views = [
    {
      id: "00000000-0000-4000-8000-000000000006",
      tableId: f.column.tableId,
      name: "Research",
      version: 1,
      definition: { filters: [], sort: null, visibleColumnIds: [] },
    },
  ];
  render(<TableEditor id={f.column.tableId} />);
  fireEvent.change(screen.getByLabelText("view"), {
    target: { value: f.views[0].id },
  });
  await waitFor(() =>
    expect(screen.getByLabelText("view")).toHaveValue(f.views[0].id),
  );
});
it("F4: unresolved view change keeps the default view and retry payload", async () => {
  f.views = [
    {
      id: "00000000-0000-4000-8000-000000000006",
      tableId: f.column.tableId,
      name: "Research",
      version: 1,
      definition: { filters: [], sort: null, visibleColumnIds: [] },
    },
  ];
  f.batch
    .mockRejectedValueOnce(new TypeError("network lost acknowledgement"))
    .mockResolvedValueOnce({ rows: [] });
  render(<TableEditor id={f.column.tableId} />);
  fireEvent.click(screen.getByRole("button", { name: "addRow" }));
  await waitFor(() =>
    expect(screen.getByRole("alert")).toHaveTextContent("network lost"),
  );
  fireEvent.change(screen.getByLabelText("view"), {
    target: { value: f.views[0].id },
  });
  expect(screen.getByLabelText("view")).toHaveValue("");
  fireEvent.click(screen.getByRole("button", { name: "retry" }));
  await waitFor(() => expect(f.batch).toHaveBeenCalledTimes(2));
  expect(f.batch.mock.calls[1]).toEqual(f.batch.mock.calls[0]);
});

it.each(["disappeared", "updated"])(
  "R1: explicit archive retry survives a %s row",
  async (change) => {
    f.batch
      .mockRejectedValueOnce(new TypeError("lost acknowledgement"))
      .mockResolvedValue({ rows: [] });
    const view = render(<TableEditor id={f.column.tableId} />);
    fireEvent.click(screen.getByRole("checkbox", { name: "selectRow" }));
    fireEvent.click(screen.getByRole("button", { name: "archiveRows" }));
    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());
    f.shown = change === "disappeared" ? [] : [{ ...f.row, version: 2 }];
    view.rerender(<TableEditor id={f.column.tableId} />);
    fireEvent.click(screen.getByRole("button", { name: "addRow" }));
    expect(f.batch).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("alert")).toHaveTextContent("errors.unresolved");
    fireEvent.click(screen.getByRole("button", { name: "retry" }));
    await waitFor(() => expect(f.batch).toHaveBeenCalledTimes(2));
    expect(f.batch.mock.calls[1]).toEqual(f.batch.mock.calls[0]);
    expect(f.batch.mock.calls[1][1].patch).toEqual([
      { id: f.row.id, version: 1, archived: true },
    ]);
    await waitFor(() =>
      expect(screen.queryByRole("alert")).not.toBeInTheDocument(),
    );
  },
);

it("R1: table archive retry preserves pre-poll metadata and intent", async () => {
  f.update
    .mockRejectedValueOnce(new TypeError("lost acknowledgement"))
    .mockResolvedValue({});
  const view = render(<TableEditor id={f.column.tableId} />);
  fireEvent.pointerDown(screen.getByRole("button", { name: "tableMenu" }), {
    button: 0,
    ctrlKey: false,
  });
  fireEvent.click(await screen.findByRole("menuitem", { name: "archive" }));
  fireEvent.click(screen.getByRole("button", { name: "archive" }));
  await waitFor(() => expect(f.update).toHaveBeenCalledOnce());
  await waitFor(() =>
    expect(
      screen.getAllByRole("button", { name: "retry" }).length,
    ).toBeGreaterThan(0),
  );
  f.tableVersion = 2;
  f.tableArchived = new Date();
  view.rerender(<TableEditor id={f.column.tableId} />);
  // Polling now says archived, but the open dialog still means Archive, and
  // only Retry can send it again.
  const confirm = screen.getByRole("button", { name: "archive" });
  expect(confirm.hasAttribute("disabled")).toBe(true);
  // The page's own banner now offers Restore; the dialog must not.
  expect(
    within(screen.getByRole("dialog")).queryByRole("button", {
      name: "restore",
    }),
  ).toBeNull();
  expect(screen.getByText("archiveDescription")).toBeTruthy();
  fireEvent.click(screen.getAllByRole("button", { name: "retry" })[0]);
  await waitFor(() => expect(f.update).toHaveBeenCalledTimes(2));
  expect(f.update.mock.calls[1]).toEqual(f.update.mock.calls[0]);
  expect(f.update.mock.calls[1][1]).toMatchObject({
    version: 1,
    archived: true,
  });
});
it("R1: reorder retry retains original column IDs and ordering after polling", async () => {
  const second = {
    ...f.column,
    id: "00000000-0000-4000-8000-000000000005",
    name: "Second",
    position: 1,
  };
  f.columns = [f.column, second];
  f.update
    .mockRejectedValueOnce(new TypeError("lost acknowledgement"))
    .mockResolvedValue({});
  const view = render(<TableEditor id={f.column.tableId} />);
  fireEvent.pointerDown(
    screen.getAllByRole("button", { name: "columnMenu" })[0],
    {
      button: 0,
      ctrlKey: false,
    },
  );
  fireEvent.click(await screen.findByRole("menuitem", { name: "moveRight" }));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "retry" })).toBeInTheDocument(),
  );
  f.tableVersion = 2;
  f.columns = [second, f.column];
  view.rerender(<TableEditor id={f.column.tableId} />);
  fireEvent.click(screen.getByRole("button", { name: "retry" }));
  await waitFor(() => expect(f.update).toHaveBeenCalledTimes(2));
  expect(f.update.mock.calls[1]).toEqual(f.update.mock.calls[0]);
  expect(
    f.update.mock.calls[1][1].columns.map((c: { id: string }) => c.id),
  ).toEqual([second.id, f.column.id]);
});
it("R1: column dialog freezes ambiguous input and retries its original schema", async () => {
  f.update
    .mockRejectedValueOnce(new TypeError("lost acknowledgement"))
    .mockResolvedValue({});
  const table = {
    id: f.column.tableId,
    workspaceId: "ws",
    title: "Table",
    description: "",
    version: 1,
    columns: [f.column],
    views: [],
    archivedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    projectId: null,
    createdBy: "user",
  };
  const onClose = vi.fn();
  const view = render(
    <TableColumnDialog
      table={table}
      column={f.column}
      onClose={onClose}
      onSaved={vi.fn()}
    />,
  );
  fireEvent.change(screen.getByLabelText("columnName"), {
    target: { value: "Renamed" },
  });
  fireEvent.click(screen.getByRole("button", { name: "save" }));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "retry" })).toBeInTheDocument(),
  );
  expect(screen.getByLabelText("columnName")).toBeDisabled();
  view.rerender(
    <TableColumnDialog
      table={{ ...table, version: 2 }}
      column={{ ...f.column, name: "Polled" }}
      onClose={onClose}
      onSaved={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "retry" }));
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  expect(f.update.mock.calls[1]).toEqual(f.update.mock.calls[0]);
});
it("column conflict cannot be acknowledged when latest-table reload fails", async () => {
  f.update.mockRejectedValueOnce({ error: "Conflict" });
  f.get.mockRejectedValueOnce(new Error("reload failed"));
  const table = {
    id: f.column.tableId,
    workspaceId: "ws",
    title: "Table",
    description: "",
    version: 1,
    columns: [f.column],
    views: [],
    archivedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    projectId: null,
    createdBy: "user",
  };
  render(
    <TableColumnDialog
      table={table}
      column={f.column}
      onClose={vi.fn()}
      onSaved={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "save" }));
  await waitFor(() => expect(f.get).toHaveBeenCalledOnce());
  expect(screen.getByRole("button", { name: "reviewLatest" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "save" })).toBeDisabled();
});
it("column conflict reload shows latest columns before rebuilding a save", async () => {
  f.update.mockRejectedValueOnce({ error: "Conflict" }).mockResolvedValue({});
  f.get.mockResolvedValueOnce({
    id: f.column.tableId,
    workspaceId: "ws",
    title: "Table",
    description: "",
    version: 2,
    columns: [{ ...f.column, name: "Latest" }],
    views: [],
    archivedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    projectId: null,
    createdBy: "user",
  });
  const table = {
    id: f.column.tableId,
    workspaceId: "ws",
    title: "Table",
    description: "",
    version: 1,
    columns: [f.column],
    views: [],
    archivedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    projectId: null,
    createdBy: "user",
  };
  render(
    <TableColumnDialog
      table={table}
      column={f.column}
      onClose={vi.fn()}
      onSaved={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "save" }));
  await waitFor(() =>
    expect(screen.getByText("Latest · types.text")).toBeInTheDocument(),
  );
  fireEvent.click(screen.getByRole("button", { name: "reviewLatest" }));
  fireEvent.click(screen.getByRole("button", { name: "save" }));
  await waitFor(() => expect(f.update).toHaveBeenCalledTimes(2));
  expect(f.update.mock.calls[1][1].version).toBe(2);
});

it("applies a just-saved view instead of reopening the default definition", async () => {
  const saved: TableView = {
    id: "00000000-0000-4000-8000-000000000006",
    tableId: f.column.tableId,
    name: "Company only",
    version: 1,
    definition: {
      filters: [],
      sort: null,
      visibleColumnIds: [f.column.id],
    },
  };
  f.columns = [f.column, f.score];
  f.view.mockResolvedValue(saved);
  // The saved view only reaches the editor through the table query; publish it
  // when the editor invalidates, the way the Core refetch does.
  f.invalidate.mockImplementation(async () => {
    // A refetch is a round trip, not a microtask: the view only becomes
    // visible to the editor after the network settles.
    await new Promise((resolve) => setTimeout(resolve, 0));
    f.views = [saved];
  });
  render(<TableEditor id={f.column.tableId} />);
  fireEvent.click(screen.getByRole("button", { name: "configureView" }));
  fireEvent.change(screen.getByLabelText("viewName"), {
    target: { value: "Company only" },
  });
  const boxes = screen
    .getAllByRole("checkbox")
    .filter((box) => box.closest("fieldset"));
  fireEvent.click(boxes[1]);
  fireEvent.click(screen.getByRole("button", { name: "save" }));
  await waitFor(() => expect(f.view).toHaveBeenCalledTimes(1));
  expect(f.view.mock.calls[0][1].definition.visibleColumnIds).toEqual([
    f.column.id,
  ]);
  await waitFor(() =>
    expect(
      screen.queryByRole("columnheader", { name: /Score/ }),
    ).not.toBeInTheDocument(),
  );
  expect(
    screen.getByRole("columnheader", { name: /Company/ }),
  ).toBeInTheDocument();
});

it("sizes the raw editor and column selects like the shared editable seam", () => {
  // These are plain <select> elements, outside the primitive list that
  // editable-text-size-primitives.test.ts guards, so they need their own check.
  render(<TableEditor id={f.column.tableId} />);
  expect(screen.getByRole("combobox", { name: "view" })).toHaveClass(
    "text-base",
    "md:text-sm",
    "h-10",
  );
  cleanup();
  render(
    <TableColumnDialog
      table={{
        id: f.column.tableId,
        workspaceId: "ws",
        title: "Table",
        description: "",
        version: 1,
        columns: [f.column],
        views: [],
        archivedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        projectId: null,
        createdBy: "user",
      }}
      column={f.column}
      onClose={vi.fn()}
      onSaved={vi.fn()}
    />,
  );
  expect(screen.getByLabelText("type")).toHaveClass(
    "text-base",
    "md:text-sm",
    "h-10",
  );
});

it("blocks link navigation when a cell save goes unresolved after listeners install", async () => {
  // The guard effect installs its click listener while the draft is the only
  // reason to guard. The cell save then fails without changing React state,
  // so a captured `unresolved` boolean would still read false and let the
  // link navigate away from a write that may have committed.
  f.batch.mockRejectedValueOnce(new TypeError("network lost acknowledgement"));
  const confirmSpy = vi.fn(() => true);
  const priorConfirm = window.confirm;
  window.confirm = confirmSpy;
  render(<TableEditor id={f.column.tableId} />);
  const cell = openCell();
  fireEvent.focus(cell);
  fireEvent.change(cell, { target: { value: "Pending value" } });
  await act(async () => fireEvent.blur(cell));
  await waitFor(() => expect(f.batch).toHaveBeenCalledTimes(1));
  // The back affordance is the labelled link the other detail pages use, so
  // its accessible name comes from its own text rather than an `aria-label`.
  const link = screen.getByRole("link", { name: "backToFiles" });
  const click = new MouseEvent("click", { bubbles: true, cancelable: true });
  act(() => link.dispatchEvent(click));
  await waitFor(() =>
    expect(
      screen
        .getAllByRole("alert")
        .some((alert) => alert.textContent === "errors.unresolved"),
    ).toBe(true),
  );
  expect(click.defaultPrevented).toBe(true);
  expect(confirmSpy).not.toHaveBeenCalled();
  window.confirm = priorConfirm;
});

// ---------------------------------------------------------------------------
// Independent-review regressions (findings F3–F7). Each one was live on the
// preview at `a90e2b868`; each assertion fails against that code.
// ---------------------------------------------------------------------------

it("F3: a cell error wraps instead of painting across the next column", async () => {
  // The shared TableCell primitive is `whitespace-nowrap`, which is right for
  // a read-only grid. A cell error is prose: under nowrap the conflict message
  // measured 536px on one line inside a 240px cell and was drawn over the
  // neighbouring column's input. `max-w-64 break-words` cannot help while
  // nowrap is inherited, so the reset has to be on the cell and the error box.
  f.batch.mockRejectedValue({ error: "Conflict" });
  render(<TableEditor id={f.column.tableId} />);
  const cell = openCell();
  fireEvent.focus(cell);
  fireEvent.change(cell, { target: { value: "Conflicting value" } });
  fireEvent.blur(cell);
  const alert = await screen.findByRole("alert");
  expect(alert.className).toContain("whitespace-normal");
  // The editor leaves while the save runs, so `cell` is a detached node now.
  expect(alert.closest("td")?.className).not.toContain("whitespace-nowrap");
});

it("F4: value cells and the row checkbox align to the top of an uneven row", () => {
  // A `long_text` column renders a Textarea that grows, so rows are uneven.
  // Centred controls float in the middle of a tall band; the row's own
  // checkbox floated worst of all.
  f.columns = [
    { ...f.column, type: "long_text" as const, name: "Notes" },
  ] as TableColumn[];
  render(<TableEditor id={f.column.tableId} />);
  fireEvent.doubleClick(screen.getAllByRole("gridcell")[0]);
  const valueCell = screen
    .getByRole("textbox", { name: "Notes" })
    .closest("td");
  expect(valueCell?.className).toContain("align-top");
  expect(valueCell?.className).not.toContain("align-middle");
  const checkboxCell = screen
    .getByRole("checkbox", { name: "selectRow" })
    .closest("th");
  expect(checkboxCell?.className).toContain("align-top");
});

it("F4b: a long-text cell is not the only filled cell in a dark row", () => {
  // The shared Textarea and Input both carry `dark:bg-quinary`. Inside the
  // grid every cell editor sets `dark:bg-transparent`; a `long_text` cell
  // without it painted a box while the rest of its row stayed transparent.
  f.columns = [
    { ...f.column, type: "long_text" as const, name: "Notes" },
  ] as TableColumn[];
  render(<TableEditor id={f.column.tableId} />);
  fireEvent.doubleClick(screen.getAllByRole("gridcell")[0]);
  expect(screen.getByRole("textbox", { name: "Notes" }).className).toContain(
    "dark:bg-transparent",
  );
});

it("F5: the back link to the Tables tab is present at every width", () => {
  // The app chrome's chevron and the breadcrumb both go to `/drive`, which
  // lands on Recents. This link is the only route back to the Tables tab, so
  // hiding it below `md` stranded phone users — and removed it from the
  // accessibility tree there.
  render(<TableEditor id={f.column.tableId} />);
  const link = screen.getByRole("link", { name: "backToFiles" });
  expect(link).toHaveAttribute("href", "/drive?view=tables");
  expect(link.className).not.toContain("hidden");
  expect(link.className).not.toContain("md:inline-flex");
});

it("F6: archived-rows mode is announced as a checked state and shown on screen", async () => {
  // Opened with the keyboard: Radix drives the pointer path off pointerdown,
  // and the keyboard path is the one that matters for the a11y claim anyway.
  const openMenu = () =>
    fireEvent.keyDown(screen.getByRole("button", { name: "tableMenu" }), {
      key: "Enter",
    });
  render(<TableEditor id={f.column.tableId} />);
  openMenu();
  const toggle = await screen.findByRole("menuitemcheckbox", {
    name: "showArchivedRows",
  });
  expect(toggle).toHaveAttribute("aria-checked", "false");
  expect(screen.queryByText("archivedRowsBadge")).not.toBeInTheDocument();

  fireEvent.click(toggle);
  // Nothing else on the page says the list is now archived rows: a shorter
  // list of disabled inputs reads as "this table is empty".
  await waitFor(() =>
    expect(screen.getByText("archivedRowsBadge")).toBeInTheDocument(),
  );

  openMenu();
  await waitFor(async () =>
    expect(
      await screen.findByRole("menuitemcheckbox", { name: "showArchivedRows" }),
    ).toHaveAttribute("aria-checked", "true"),
  );
});

it("F7: the CSV picker exposes exactly one control to assistive technology", () => {
  render(<TableCreateDialog workspaceId={null} />);
  fireEvent.click(screen.getByRole("button", { name: "newTable" }));
  // The visible trigger and the filename readout duplicated the native input,
  // so the picker appeared twice and "No file chosen" was announced twice.
  expect(
    screen.queryByRole("button", { name: "chooseCsv" }),
  ).not.toBeInTheDocument();
  expect(screen.getByLabelText("importCsv")).toBeInTheDocument();
  const trigger = screen.getByText("chooseCsv").closest("button");
  expect(trigger).toHaveAttribute("aria-hidden", "true");
  expect(trigger).toHaveAttribute("tabindex", "-1");
  // The colour utility has to sit on the same `has-[:focus-visible]` variant
  // as the ring itself: a plain `focus-visible:` never matches the wrapper,
  // which is not focusable, so the ring fell back to `currentColor` — it
  // painted near-black instead of the shared blue halo.
  const ringed = trigger?.parentElement;
  expect(ringed?.className).toContain("has-[:focus-visible]:ring-ring");
  expect(ringed?.className).not.toMatch(/(?:^|\s)focus-visible:ring-ring/);
});

// --- Round three: surface and whitespace -------------------------------------

it("R5: the grid sits on the shared large-surface panel, not on bare page", () => {
  const { container } = render(<TableEditor id={f.column.tableId} />);
  const surface = container.querySelector("table")?.closest("div.rounded-xl");
  expect(surface).not.toBeNull();
  const classes = [...(surface?.classList ?? [])];
  // `bg-card` is `--background` in dark mode and white-on-white in light, so
  // the old surface was invisible against the page and read as a bare border.
  expect(classes).toContain("bg-card-background");
  expect(classes).not.toContain("bg-card");
  expect(classes).not.toContain("border");
});

it("R5: rows still show a hover that is not the panel's own colour", () => {
  const { container } = render(<TableEditor id={f.column.tableId} />);
  const row = container.querySelector("tbody tr");
  expect(row).not.toBeNull();
  const classes = [...(row?.classList ?? [])];
  expect(classes).toContain("hover:bg-accent");
  // The panel paints --card-background, so that fill would not show.
  expect(classes).not.toContain("hover:bg-card-background");
});

it("R6: the editor adds no second page gutter on top of the app shell's", () => {
  const { container } = render(<TableEditor id={f.column.tableId} />);
  const outer = container.firstElementChild as HTMLElement;
  // `<main>` in the app shell owns the single `p-4` gutter, and its comment
  // says pages must not add one of their own.
  expect(outer.className).not.toMatch(/\bp-4\b/);
  expect(outer.className).not.toMatch(/\bmd:p-6\b/);
});

it("R1: the list owns no archived toggle of its own", () => {
  render(<TableList workspaceId={null} archived={false} />);
  // The page's filter row owns this now; the list only receives the state.
  expect(screen.queryByRole("button", { name: /archiv/i })).toBeNull();
  expect(screen.queryByText("showArchived")).toBeNull();
  expect(screen.queryByText("showActive")).toBeNull();
});

const secondRow = {
  ...f.row,
  id: "00000000-0000-4000-8000-000000000006",
  values: { [f.column.id]: "Second" },
};

it("R7: the row handle moves a row by keyboard, after its new neighbour", async () => {
  f.shown = [f.row, secondRow];
  f.batch.mockResolvedValue({ batchId: "batch", rows: [] });
  render(<TableEditor id={f.column.tableId} />);
  const [first, second] = screen.getAllByRole("button", { name: "reorderRow" });
  fireEvent.keyDown(first, { key: "ArrowDown" });
  await waitFor(() =>
    expect(f.batch).toHaveBeenCalledWith(
      f.column.tableId,
      expect.objectContaining({
        patch: [{ id: f.row.id, version: 1, afterRowId: secondRow.id }],
      }),
    ),
  );
  fireEvent.keyDown(second, { key: "ArrowUp" });
  await waitFor(() =>
    expect(f.batch).toHaveBeenLastCalledWith(
      f.column.tableId,
      expect.objectContaining({
        patch: [{ id: secondRow.id, version: 1, afterRowId: null }],
      }),
    ),
  );
});

it("R7: a sort defines the order, so rows lose their drag handles", async () => {
  f.shown = [f.row, secondRow];
  render(<TableEditor id={f.column.tableId} />);
  expect(screen.getAllByRole("button", { name: "reorderRow" })).toHaveLength(2);
  fireEvent.pointerDown(screen.getByRole("button", { name: "columnMenu" }), {
    button: 0,
    ctrlKey: false,
  });
  fireEvent.click(
    await screen.findByRole("menuitem", { name: "sortAscending" }),
  );
  await waitFor(() =>
    expect(
      screen.queryAllByRole("button", { name: "reorderRow" }),
    ).toHaveLength(0),
  );
});

it("R7: the column handle moves a column by keyboard", async () => {
  const second = { ...f.column, id: f.score.id, name: "Second", position: 1 };
  f.columns = [f.column, second];
  f.update.mockResolvedValue({});
  render(<TableEditor id={f.column.tableId} />);
  fireEvent.keyDown(
    screen.getAllByRole("button", { name: "reorderColumn" })[0],
    { key: "ArrowRight" },
  );
  await waitFor(() => expect(f.update).toHaveBeenCalledTimes(1));
  expect(
    f.update.mock.calls[0][1].columns.map(
      (column: { id: string }) => column.id,
    ),
  ).toEqual([second.id, f.column.id]);
});

it("S1: a row number holds the row chrome and the first column sticks", () => {
  render(<TableEditor id={f.column.tableId} />);
  const number = screen.getByRole("rowheader", { name: /1/ });
  expect(number).toContainElement(
    screen.getByRole("checkbox", { name: "selectRow" }),
  );
  expect(number.className).toContain("sticky");
  expect(screen.getAllByRole("gridcell")[0].className).toContain("md:sticky");
  expect(screen.getByRole("grid")).toHaveStyle({ width: "264px" });
});

it("S2: arrow keys move the selection between cells", () => {
  const second = { ...f.column, id: f.score.id, name: "Second", position: 1 };
  f.columns = [f.column, second];
  render(<TableEditor id={f.column.tableId} />);
  const [first, next] = screen.getAllByRole("gridcell");
  expect(first).toHaveAttribute("tabindex", "0");
  act(() => first.focus());
  fireEvent.keyDown(first, { key: "ArrowRight" });
  expect(next).toHaveFocus();
  expect(next).toHaveAttribute("aria-selected", "true");
  expect(next).toHaveAttribute("tabindex", "0");
  expect(first).toHaveAttribute("tabindex", "-1");
});

it("S3: a keyboard resize saves the width through the column update", async () => {
  f.update.mockResolvedValue({});
  render(<TableEditor id={f.column.tableId} />);
  const handle = screen.getByRole("separator", { name: "resizeColumn" });
  expect(handle).toHaveAttribute("aria-valuenow", "200");
  fireEvent.keyDown(handle, { key: "ArrowRight" });
  expect(handle).toHaveAttribute("aria-valuenow", "216");
  await waitFor(() => expect(f.update).toHaveBeenCalledTimes(1));
  const [, body] = f.update.mock.calls[0];
  expect(body.version).toBe(1);
  expect(body.columns[0]).toMatchObject({ id: f.column.id, width: 216 });
});

it("S4: wrap text is a column toggle saved for everyone", async () => {
  f.update.mockResolvedValue({});
  render(<TableEditor id={f.column.tableId} />);
  fireEvent.keyDown(screen.getByRole("button", { name: "columnMenu" }), {
    key: "Enter",
  });
  const toggle = await screen.findByRole("menuitemcheckbox", {
    name: "wrapText",
  });
  expect(toggle).toHaveAttribute("aria-checked", "false");
  fireEvent.click(toggle);
  await waitFor(() => expect(f.update).toHaveBeenCalledTimes(1));
  expect(f.update.mock.calls[0][1].columns[0]).toMatchObject({ wrap: true });
});

it("S5: a rejected layout save is reverted with a toast", async () => {
  f.update.mockRejectedValue({ error: "Conflict" });
  render(<TableEditor id={f.column.tableId} />);
  const handle = screen.getByRole("separator", { name: "resizeColumn" });
  fireEvent.keyDown(handle, { key: "ArrowLeft" });
  expect(handle).toHaveAttribute("aria-valuenow", "184");
  await waitFor(() => expect(f.toastError).toHaveBeenCalledTimes(1));
  expect(f.toastError).toHaveBeenCalledWith("errors.layout");
  await waitFor(() => expect(handle).toHaveAttribute("aria-valuenow", "200"));
});

it("R8: a tag column filters by picking one of its options", () => {
  Object.assign(f.column, {
    type: "multiple_select",
    options: ["lead", "customer"],
  });
  try {
    render(<TableEditor id={f.column.tableId} />);
    fireEvent.click(screen.getByRole("button", { name: "configureView" }));
    fireEvent.change(screen.getByLabelText("filter"), {
      target: { value: f.column.id },
    });
    const value = screen.getByLabelText("filterValue");
    expect(value.tagName).toBe("SELECT");
    expect(
      [...(value as HTMLSelectElement).options].map((option) => option.value),
    ).toEqual(["", "lead", "customer"]);
    fireEvent.change(value, { target: { value: "lead" } });
    expect(value).toHaveValue("lead");
  } finally {
    Object.assign(f.column, { type: "text", options: [] });
  }
});

it("R9: a move waits for the one in flight, and a failed move refreshes", async () => {
  f.shown = [f.row, secondRow];
  let fail: (error: unknown) => void = () => {};
  f.batch.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));
  render(<TableEditor id={f.column.tableId} />);
  const [first] = screen.getAllByRole("button", { name: "reorderRow" });
  fireEvent.keyDown(first, { key: "ArrowDown" });
  fireEvent.keyDown(first, { key: "ArrowDown" });
  await waitFor(() => expect(f.batch).toHaveBeenCalledTimes(1));
  f.invalidate.mockClear();
  fail({ error: "Conflict" });
  await waitFor(() =>
    expect(f.invalidate).toHaveBeenCalledWith({
      queryKey: ["table-rows", f.column.tableId],
    }),
  );
  expect(f.batch).toHaveBeenCalledTimes(1);
});

it("R10: a Last updated column shows the row's time and is never edited or filtered", () => {
  f.columns = [
    f.column,
    {
      ...f.score,
      id: "00000000-0000-4000-8000-000000000006",
      name: "Last updated",
      type: "last_updated",
    },
  ];
  render(<TableEditor id={f.column.tableId} />);
  expect(screen.getByText("date").tagName).toBe("TIME");
  expect(screen.queryByRole("textbox", { name: "Last updated" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "configureView" }));
  expect(
    [...(screen.getByLabelText("filter") as HTMLSelectElement).options].map(
      (option) => option.value,
    ),
  ).toEqual(["", f.column.id]);
});

const tags = {
  ...f.column,
  id: "00000000-0000-4000-8000-000000000007",
  name: "Tags",
  type: "multiple_select" as const,
  options: ["lead", "customer"],
  position: 1,
};
function rowsFilters() {
  return (f.rowsKey[2] as TableView["definition"]).filters;
}

it("R11: a quick filter picks tags without opening view settings, and clears", async () => {
  f.columns = [f.column, tags];
  render(<TableEditor id={f.column.tableId} />);
  fireEvent.pointerDown(screen.getByRole("button", { name: "quickFilter" }), {
    button: 0,
    ctrlKey: false,
  });
  fireEvent.click(
    await screen.findByRole("menuitemcheckbox", { name: "lead" }),
  );
  fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "customer" }));
  await waitFor(() =>
    expect(rowsFilters()).toEqual([
      { columnId: tags.id, operator: "contains", value: ["lead", "customer"] },
    ]),
  );
  expect(screen.getByText("matchingRows")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "clearFilters" }));
  await waitFor(() => expect(rowsFilters()).toEqual([]));
  expect(screen.queryByText("matchingRows")).toBeNull();
});

it("R11: tags render as chips, and a chip filters the grid by that tag", async () => {
  f.columns = [f.column, tags];
  f.shown = [{ ...f.row, values: { ...f.row.values, [tags.id]: ["lead"] } }];
  render(<TableEditor id={f.column.tableId} />);
  fireEvent.click(screen.getByRole("button", { name: "filterByTag" }));
  await waitFor(() =>
    expect(rowsFilters()).toEqual([
      { columnId: tags.id, operator: "contains", value: ["lead"] },
    ]),
  );
  fireEvent.click(screen.getByRole("button", { name: "removeFilter" }));
  await waitFor(() => expect(rowsFilters()).toEqual([]));
  const chip = screen.getByRole("button", { name: "filterByTag" });
  fireEvent.doubleClick(chip.closest("td") as HTMLElement);
  expect(screen.getByRole("textbox", { name: "Tags" })).toHaveValue("lead");
});

describe("archive rows", () => {
  function archive() {
    render(<TableEditor id={f.column.tableId} />);
    fireEvent.click(screen.getByRole("checkbox", { name: "selectRow" }));
    fireEvent.click(screen.getByRole("button", { name: "archiveRows" }));
  }
  it("takes the rows off the page before the save answers", async () => {
    f.batch.mockReturnValue(new Promise(() => {}));
    archive();
    await waitFor(() => expect(f.batch).toHaveBeenCalledOnce());
    // A load under way would put the rows back, and so would a poll.
    expect(f.cancelQueries).toHaveBeenCalledWith({ queryKey: f.rowsKey });
    expect(f.rowsPoll()).toBe(false);
    expect(f.setQueryData).toHaveBeenCalledOnce();
    const [key, update] = f.setQueryData.mock.calls[0];
    expect(key).toEqual(f.rowsKey);
    const other = { ...f.row, id: "00000000-0000-4000-8000-000000000009" };
    expect(
      update({ rows: [f.row, other], nextCursor: "next", total: 7 }),
    ).toEqual({ rows: [other], nextCursor: "next", total: 6 });
    expect(update(undefined)).toBeUndefined();
    // The selection goes with its rows.
    expect(
      screen.queryByRole("button", { name: "archiveRows" }),
    ).not.toBeInTheDocument();
  });
  it("polls again once the save is over", async () => {
    f.batch.mockResolvedValue({ rows: [] });
    archive();
    await waitFor(() => expect(f.batch).toHaveBeenCalledOnce());
    await waitFor(() => expect(f.rowsPoll()).toBe(3000));
  });
  it("sends nothing when no selected row is on the page", () => {
    const view = render(<TableEditor id={f.column.tableId} />);
    fireEvent.click(screen.getByRole("checkbox", { name: "selectRow" }));
    f.shown = [];
    view.rerender(<TableEditor id={f.column.tableId} />);
    fireEvent.click(screen.getByRole("button", { name: "archiveRows" }));
    expect(f.setQueryData).not.toHaveBeenCalled();
    expect(f.batch).not.toHaveBeenCalled();
  });
  it("reloads the page when the save is rejected", async () => {
    f.batch.mockRejectedValue({ error: "Forbidden", message: "No" });
    archive();
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent("errors.archiveRows"),
    );
    expect(f.invalidate).toHaveBeenCalledWith({
      queryKey: ["table-rows", f.column.tableId],
    });
  });
});
it("opens Find and replace from the table menu, not on an archived table", async () => {
  const view = render(<TableEditor id={f.column.tableId} />);
  fireEvent.pointerDown(screen.getByRole("button", { name: "tableMenu" }), {
    button: 0,
    ctrlKey: false,
  });
  fireEvent.click(
    await screen.findByRole("menuitem", { name: "findReplace.title" }),
  );
  expect(
    screen.getByRole("dialog", { name: "findReplace.title" }),
  ).toBeInTheDocument();
  view.unmount();
  f.tableArchived = new Date();
  render(<TableEditor id={f.column.tableId} />);
  fireEvent.pointerDown(screen.getByRole("button", { name: "tableMenu" }), {
    button: 0,
    ctrlKey: false,
  });
  await screen.findByRole("menuitem", { name: "exportCsv" });
  expect(
    screen.queryByRole("menuitem", { name: "findReplace.title" }),
  ).not.toBeInTheDocument();
});

it("downloads the shown rows as an Excel workbook named after the table", async () => {
  f.query.mockResolvedValue({
    rows: [{ ...f.row, values: { [f.column.id]: "007" } }],
    nextCursor: null,
  });
  const blobs: Blob[] = [];
  vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
    blobs.push(blob as Blob);
    return "blob:xlsx";
  });
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  const click = vi
    .spyOn(HTMLAnchorElement.prototype, "click")
    .mockImplementation(() => {});
  render(<TableEditor id={f.column.tableId} />);
  fireEvent.pointerDown(screen.getByRole("button", { name: "tableMenu" }), {
    button: 0,
    ctrlKey: false,
  });
  fireEvent.click(await screen.findByRole("menuitem", { name: "exportXlsx" }));

  await waitFor(() => expect(click).toHaveBeenCalled());
  expect((click.mock.contexts[0] as HTMLAnchorElement).download).toBe(
    "Fixture table.xlsx",
  );
  expect(blobs[0]?.type).toBe(
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  );
  expect(f.query).toHaveBeenCalledWith(
    f.column.tableId,
    expect.objectContaining({ archived: false, limit: 100 }),
  );
  vi.restoreAllMocks();
});

it("says a cell is too long for Excel and offers CSV instead of downloading", async () => {
  f.query.mockResolvedValue({
    rows: [{ ...f.row, values: { [f.column.id]: "a".repeat(32_768) } }],
    nextCursor: null,
  });
  const click = vi
    .spyOn(HTMLAnchorElement.prototype, "click")
    .mockImplementation(() => {});
  render(<TableEditor id={f.column.tableId} />);
  fireEvent.pointerDown(screen.getByRole("button", { name: "tableMenu" }), {
    button: 0,
    ctrlKey: false,
  });
  fireEvent.click(await screen.findByRole("menuitem", { name: "exportXlsx" }));

  await waitFor(() =>
    expect(screen.getByRole("alert")).toHaveTextContent("errors.xlsxCell"),
  );
  expect(click).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

it("archive and restore confirm in their own words, not Save", async () => {
  render(<TableEditor id={f.column.tableId} />);
  fireEvent.pointerDown(screen.getByRole("button", { name: "tableMenu" }), {
    button: 0,
    ctrlKey: false,
  });
  fireEvent.click(await screen.findByRole("menuitem", { name: "archive" }));
  expect(screen.getByRole("button", { name: "archive" })).toBeTruthy();
  expect(screen.getByText("archiveDescription")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "save" })).toBeNull();
  cleanup();

  f.tableArchived = new Date();
  render(<TableEditor id={f.column.tableId} />);
  fireEvent.pointerDown(screen.getByRole("button", { name: "tableMenu" }), {
    button: 0,
    ctrlKey: false,
  });
  fireEvent.click(await screen.findByRole("menuitem", { name: "restore" }));
  expect(screen.getByRole("button", { name: "restore" })).toBeTruthy();
  expect(screen.getByText("restoreDescription")).toBeTruthy();
  expect(screen.queryByText("archiveDescription")).toBeNull();
});

it("an archived table restores from its banner and says how to add rows", async () => {
  f.tableArchived = new Date();
  f.shown = [];
  f.update.mockResolvedValue({});
  render(<TableEditor id={f.column.tableId} />);

  expect(screen.getByText("noRowsArchived")).toBeTruthy();
  expect(screen.queryByText("noRows")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "restore" }));
  const dialog = await screen.findByRole("dialog", { name: "restore" });
  expect(within(dialog).getByText("restoreDescription")).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "restore" }));
  await waitFor(() => expect(f.update).toHaveBeenCalledOnce());
  expect(f.update.mock.calls[0][1]).toMatchObject({
    version: 1,
    archived: false,
  });
});

it("an archived table's filtered empty grid keeps the filter hint", () => {
  f.tableArchived = new Date();
  f.shown = [];
  f.views = [
    {
      id: "00000000-0000-4000-8000-000000000007",
      tableId: f.column.tableId,
      name: "Filtered",
      version: 1,
      definition: {
        filters: [
          { columnId: f.column.id, operator: "contains", value: "zzz" },
        ],
        sort: null,
        visibleColumnIds: [],
      },
    },
  ] as TableView[];
  render(<TableEditor id={f.column.tableId} />);
  fireEvent.change(screen.getByLabelText("view"), {
    target: { value: f.views[0].id },
  });

  expect(screen.getByText("noRowsArchivedFiltered")).toBeTruthy();
  expect(screen.queryByText("noRows")).toBeNull();
  expect(screen.queryByText("noRowsArchived")).toBeNull();
});

it("closing the restore dialog returns focus to the notice's Restore", async () => {
  f.tableArchived = new Date();
  render(<TableEditor id={f.column.tableId} />);
  const opener = screen.getByRole("button", { name: "restore" });
  opener.focus();
  fireEvent.click(opener);
  await screen.findByRole("dialog", { name: "restore" });
  fireEvent.keyDown(document.activeElement ?? document.body, {
    key: "Escape",
  });
  await waitFor(() => expect(document.activeElement).toBe(opener));
});

it("a restore from the notice leaves focus on Table options", async () => {
  f.tableArchived = new Date();
  f.update.mockResolvedValue({});
  const view = render(<TableEditor id={f.column.tableId} />);
  fireEvent.click(screen.getByRole("button", { name: "restore" }));
  const dialog = await screen.findByRole("dialog", { name: "restore" });
  fireEvent.click(within(dialog).getByRole("button", { name: "restore" }));
  await waitFor(() => expect(f.update).toHaveBeenCalledOnce());
  // The table GET is still held: the dialog closes while the notice and its
  // Restore button are still on the page.
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  const menu = screen.getByRole("button", { name: "tableMenu" });
  expect(screen.getByText("archivedNotice")).toBeTruthy();
  await waitFor(() => expect(document.activeElement).toBe(menu));
  // The GET lands and the notice goes; focus stays on Table options.
  f.tableArchived = null;
  view.rerender(<TableEditor id={f.column.tableId} />);
  expect(screen.queryByText("archivedNotice")).toBeNull();
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "tableMenu" }),
  );
});
