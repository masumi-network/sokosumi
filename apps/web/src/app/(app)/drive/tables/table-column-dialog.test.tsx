import type { DataTable, TableColumn } from "@sokosumi/core-client";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TableColumnDialog } from "./table-column-dialog";

const f = vi.hoisted(() => ({ update: vi.fn(), get: vi.fn() }));
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));
vi.mock("@/lib/services/data-table.client", () => ({
  dataTableService: { update: f.update, get: f.get },
}));

const status: TableColumn = {
  id: "11111111-1111-4111-8111-111111111111",
  tableId: "t",
  name: "Status",
  description: "",
  type: "single_select",
  options: ["New", "Won"],
  position: 0,
  version: 1,
  width: null,
  wrap: null,
  defaultValue: null,
};
const table = { id: "t", version: 3, columns: [status] } as DataTable;

function open(column?: TableColumn) {
  const onSaved = vi.fn();
  render(
    <TableColumnDialog
      table={table}
      column={column}
      onClose={() => {}}
      onSaved={onSaved}
    />,
  );
  return onSaved;
}
const sentColumns = () =>
  (f.update.mock.calls[0]?.[1] as { columns: TableColumn[] }).columns;

describe("TableColumnDialog default value", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("saves a select column's default from its options", async () => {
    f.update.mockResolvedValue({});
    const onSaved = open(status);
    fireEvent.change(screen.getByLabelText("defaultValue"), {
      target: { value: "New" },
    });
    fireEvent.click(screen.getByRole("button", { name: "save" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(sentColumns()[0]).toMatchObject({ defaultValue: "New" });
  });

  it("clears the default when the type changes", async () => {
    f.update.mockResolvedValue({});
    open({ ...status, defaultValue: "New" });
    expect(screen.getByLabelText("defaultValue")).toHaveValue("New");
    fireEvent.change(screen.getByLabelText("type"), {
      target: { value: "number" },
    });
    // Saved at once: the reset itself must send the cleared default.
    fireEvent.click(screen.getByRole("button", { name: "save" }));
    await waitFor(() => expect(f.update).toHaveBeenCalled());
    expect(sentColumns()[0]).toHaveProperty("type", "number");
    expect(sentColumns()[0]).toHaveProperty("defaultValue", null);
  });

  it("parses a number default", async () => {
    f.update.mockResolvedValue({});
    open({ ...status, type: "number", options: [] });
    fireEvent.change(screen.getByLabelText("defaultValue"), {
      target: { value: "1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "save" }));
    await waitFor(() => expect(f.update).toHaveBeenCalled());
    expect(sentColumns()[0]).toHaveProperty("defaultValue", 1);
  });

  it("saves a text default that counts up, after refusing one without a number", async () => {
    f.update.mockResolvedValue({});
    open({ ...status, type: "text", options: [] });
    fireEvent.click(screen.getByRole("checkbox", { name: "countUp" }));
    const first = screen.getByLabelText("countFirst");
    fireEvent.change(first, { target: { value: "INV" } });
    fireEvent.click(screen.getByRole("button", { name: "save" }));
    expect(first).toHaveAccessibleDescription(/countInvalid/);
    expect(f.update).not.toHaveBeenCalled();
    fireEvent.change(first, { target: { value: "INV-0001" } });
    fireEvent.click(screen.getByRole("button", { name: "save" }));
    await waitFor(() => expect(f.update).toHaveBeenCalled());
    expect(sentColumns()[0]).toHaveProperty("defaultValue", {
      countFrom: "INV-0001",
    });
  });

  it("opens a counting default as one, and turning it off keeps the text", async () => {
    f.update.mockResolvedValue({});
    open({
      ...status,
      type: "text",
      options: [],
      defaultValue: { countFrom: "INV-0001" },
    });
    expect(screen.getByLabelText("countFirst")).toHaveValue("INV-0001");
    fireEvent.click(screen.getByRole("checkbox", { name: "countUp" }));
    fireEvent.click(screen.getByRole("button", { name: "save" }));
    await waitFor(() => expect(f.update).toHaveBeenCalled());
    expect(sentColumns()[0]).toHaveProperty("defaultValue", "INV-0001");
  });

  it("leaves an untouched default out, so a retry after a conflict keeps the newer one", async () => {
    f.update
      .mockRejectedValueOnce({ error: "Conflict" })
      .mockResolvedValueOnce({});
    f.get.mockResolvedValue({
      ...table,
      version: 4,
      columns: [{ ...status, defaultValue: "Won" }],
    });
    const onSaved = open({ ...status, defaultValue: "New" });
    fireEvent.change(screen.getByLabelText("columnName"), {
      target: { value: "Stage" },
    });
    fireEvent.click(screen.getByRole("button", { name: "save" }));
    // The review lists the latest default before the retry.
    expect(await screen.findByText(/defaultValue: Won/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "reviewLatest" }));
    fireEvent.click(screen.getByRole("button", { name: "save" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    const retry = f.update.mock.calls[1]?.[1] as {
      columns: TableColumn[];
      version: number;
    };
    expect(retry.version).toBe(4);
    expect(retry.columns[0]).toMatchObject({ name: "Stage" });
    expect(retry.columns[0]).not.toHaveProperty("defaultValue");
  });

  it("refuses a default that does not fit the column", async () => {
    open({ ...status, type: "email", options: [] });
    fireEvent.change(screen.getByLabelText("defaultValue"), {
      target: { value: "not an email" },
    });
    fireEvent.click(screen.getByRole("button", { name: "save" }));
    const field = screen.getByLabelText("defaultValue");
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(field).toHaveAccessibleDescription(/defaultValueInvalid/);
    expect(field).toHaveFocus();
    expect(f.update).not.toHaveBeenCalled();
  });

  it("keeps a default whose option was removed visible and refuses it", async () => {
    open({ ...status, defaultValue: "New" });
    fireEvent.change(screen.getByLabelText("options"), {
      target: { value: "Fresh; Won" },
    });
    const field = screen.getByLabelText("defaultValue");
    expect(field).toHaveValue("New");
    expect(
      screen.getByRole("option", { name: "defaultValueMissing" }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "save" }));
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(field).toHaveFocus();
    expect(f.update).not.toHaveBeenCalled();
  });

  it("offers no default for a Last updated column", () => {
    open({ ...status, type: "last_updated", options: [] });
    expect(screen.queryByLabelText("defaultValue")).toBeNull();
  });
});
