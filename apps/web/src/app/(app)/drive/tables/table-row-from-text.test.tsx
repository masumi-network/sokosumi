import type { DataTable } from "@sokosumi/core-client";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TableRowFromText } from "./table-row-from-text";

const f = vi.hoisted(() => ({ rowFromText: vi.fn(), batch: vi.fn() }));
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
}));
vi.mock("@/lib/services/data-table.client", () => ({
  dataTableService: { rowFromText: f.rowFromText, batch: f.batch },
}));

const name = {
  id: "00000000-0000-4000-8000-000000000001",
  name: "Name",
  type: "text",
  options: [],
};
const signed = {
  id: "00000000-0000-4000-8000-000000000002",
  name: "Signed",
  type: "checkbox",
  options: [],
};
const phone = {
  id: "00000000-0000-4000-8000-000000000003",
  name: "Phone",
  type: "text",
  options: [],
};
const updated = {
  id: "00000000-0000-4000-8000-000000000004",
  name: "Updated",
  type: "last_updated",
  options: [],
};
const table = {
  id: "00000000-0000-4000-8000-000000000009",
  columns: [name, signed, phone, updated],
} as unknown as DataTable;

function open() {
  const onDone = vi.fn();
  const onClose = vi.fn();
  render(<TableRowFromText table={table} onClose={onClose} onDone={onDone} />);
  return { onDone, onClose };
}
function paste(text: string) {
  fireEvent.change(screen.getByLabelText("rowFromText.text"), {
    target: { value: text },
  });
}

describe("TableRowFromText", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("shows the draft against the columns, then adds it as one row", async () => {
    f.rowFromText.mockResolvedValue({ [name.id]: "Ada", [signed.id]: false });
    f.batch.mockResolvedValue({});
    const { onDone, onClose } = open();

    expect(
      screen.getByRole("button", { name: "rowFromText.read" }),
    ).toBeDisabled();
    paste("Ada has not signed yet");
    fireEvent.click(screen.getByRole("button", { name: "rowFromText.read" }));

    expect(await screen.findByText("Ada")).toBeInTheDocument();
    expect(f.rowFromText).toHaveBeenCalledWith(
      table.id,
      "Ada has not signed yet",
    );
    expect(screen.getByText("no")).toBeInTheDocument();
    expect(
      screen.getByText('rowFromText.empty {"columns":"Phone"}'),
    ).toBeInTheDocument();
    expect(screen.queryByText("Updated")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "rowFromText.add" }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(f.batch).toHaveBeenCalledWith(table.id, {
      insert: [{ values: { [name.id]: "Ada", [signed.id]: false } }],
      key: expect.any(String),
    });
    expect(onClose).toHaveBeenCalled();
  });

  it("asks again after the text changes", async () => {
    f.rowFromText.mockResolvedValue({ [name.id]: "Ada" });
    open();
    paste("Ada");
    fireEvent.click(screen.getByRole("button", { name: "rowFromText.read" }));
    await screen.findByRole("button", { name: "rowFromText.add" });

    paste("Grace");

    expect(screen.queryByText("Ada")).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "rowFromText.read" }),
    ).toBeEnabled();
  });

  it("says when nothing matched and offers no Add", async () => {
    f.rowFromText.mockResolvedValue({});
    open();
    paste("hello");
    fireEvent.click(screen.getByRole("button", { name: "rowFromText.read" }));

    expect(await screen.findByText("rowFromText.nothing")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "rowFromText.add" }),
    ).not.toBeInTheDocument();
  });

  it("shows a failed read and keeps the text", async () => {
    f.rowFromText.mockRejectedValue(new Error("Could not read that text."));
    open();
    paste("Ada");
    fireEvent.click(screen.getByRole("button", { name: "rowFromText.read" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not read that text.",
    );
    expect(screen.getByLabelText("rowFromText.text")).toHaveValue("Ada");
  });
});
