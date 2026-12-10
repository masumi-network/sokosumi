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

const col = (
  n: number,
  name: string,
  type: string,
  options: string[] = [],
) => ({
  id: `00000000-0000-4000-8000-00000000000${n}`,
  name,
  type,
  options,
});
const name = col(1, "Name", "text");
const email = col(2, "Email", "email");
const signed = col(3, "Signed", "checkbox");
const teams = col(4, "Teams", "multiple_select", [
  "Research; Development",
  "Sales",
]);
const seats = col(5, "Seats", "number");
const updated = col(6, "Updated", "last_updated");
const table = {
  id: "00000000-0000-4000-8000-000000000009",
  columns: [name, email, signed, teams, seats, updated],
} as unknown as DataTable;

function open() {
  const onDone = vi.fn();
  const onClose = vi.fn();
  const onChanged = vi.fn();
  render(
    <TableRowFromText
      table={table}
      onClose={onClose}
      onDone={onDone}
      onChanged={onChanged}
    />,
  );
  return { onDone, onClose, onChanged };
}
function paste(text: string) {
  fireEvent.change(screen.getByLabelText("rowFromText.text"), {
    target: { value: text },
  });
}
async function read(values: Record<string, unknown>) {
  f.rowFromText.mockResolvedValue(values);
  paste("Ada from Acme");
  fireEvent.click(screen.getByRole("button", { name: "rowFromText.read" }));
  await screen.findByRole("button", { name: "rowFromText.add" });
}
function add() {
  fireEvent.click(screen.getByRole("button", { name: "rowFromText.add" }));
}

describe("TableRowFromText", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("shows every column as an editable field and adds the edited row", async () => {
    f.batch.mockResolvedValue({});
    const { onDone, onClose } = open();
    expect(
      screen.getByRole("button", { name: "rowFromText.read" }),
    ).toBeDisabled();

    await read({ [name.id]: "Ada", [seats.id]: 1250.5 });

    expect(f.rowFromText).toHaveBeenCalledWith(table.id, "Ada from Acme");
    expect(screen.getByLabelText("Name")).toHaveValue("Ada");
    expect(screen.getByLabelText("Seats")).toHaveValue("1250.5");
    expect(screen.getByLabelText("Email")).toHaveValue("");
    expect(screen.queryByLabelText("Updated")).not.toBeInTheDocument();
    expect(
      screen.getByText('rowFromText.filled {"count":2,"total":5}'),
    ).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Ada Lovelace" },
    });
    fireEvent.change(screen.getByLabelText("Email"), {
      target: { value: "ada@acme.example" },
    });
    fireEvent.click(screen.getByLabelText("Signed"));
    fireEvent.click(screen.getByLabelText("Research; Development"));
    add();

    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(f.batch).toHaveBeenCalledWith(table.id, {
      insert: [
        {
          values: {
            [name.id]: "Ada Lovelace",
            [email.id]: "ada@acme.example",
            [signed.id]: true,
            [teams.id]: ["Research; Development"],
            [seats.id]: 1250.5,
          },
        },
      ],
      key: expect.any(String),
    });
    expect(onClose).toHaveBeenCalled();
  });

  it("marks an invalid field and adds nothing", async () => {
    open();
    await read({ [name.id]: "Ada" });
    fireEvent.change(screen.getByLabelText("Email"), {
      target: { value: "nope" },
    });
    add();

    expect(screen.getByLabelText("Email")).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    expect(screen.getByText("errors.email")).toBeInTheDocument();
    expect(f.batch).not.toHaveBeenCalled();
  });

  it("asks again after the text changes", async () => {
    open();
    await read({ [name.id]: "Ada" });

    paste("Grace");

    expect(screen.queryByLabelText("Name")).not.toBeInTheDocument();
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

  it("lets the person leave after a save that may have landed, and reloads the table", async () => {
    f.batch.mockRejectedValue(new Error("Failed to fetch"));
    const { onClose, onChanged, onDone } = open();
    await read({ [name.id]: "Ada" });
    add();
    await screen.findByRole("alert");
    expect(screen.getByRole("button", { name: "retry" })).toBeEnabled();

    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(onChanged).toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
  });
});
