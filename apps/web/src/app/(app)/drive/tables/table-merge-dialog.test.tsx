import type { DataTable, TableColumn, TableRow } from "@sokosumi/core-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TableMergeDialog } from "./table-merge-dialog";

const f = vi.hoisted(() => ({
  upload: vi.fn(),
  session: {
    data: { session: { activeOrganizationId: "org-1" } } as unknown,
  },
}));
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
}));
vi.mock("@/lib/auth/auth.client", () => ({ useSession: () => f.session }));
vi.mock("@/lib/utils/drive-file-upload.client", () => ({
  uploadDriveFile: f.upload,
}));

function column(id: string, name: string, position: number): TableColumn {
  return {
    id,
    name,
    type: "text",
    options: [],
    width: null,
    wrap: null,
    tableId: "t1",
    position,
    version: 1,
  };
}
function row(id: string, values: TableRow["values"]): TableRow {
  const at = new Date(0);
  return {
    id,
    tableId: "t1",
    values,
    evidence: {},
    version: 1,
    archivedAt: null,
    createdAt: at,
    updatedAt: at,
  };
}
const table = {
  id: "t1",
  title: "Course / 2026",
  columns: [column("c1", "Name", 0), column("c2", "Course", 1)],
} satisfies Partial<DataTable> as DataTable;
const rows = [
  row("r1", { c1: "Ada", c2: "Maths" }),
  row("r2", { c1: "Grace", c2: "Physics" }),
];

function show(list: TableRow[] | null | undefined) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TableMergeDialog table={table} rows={list} onClose={vi.fn()} />
    </QueryClientProvider>,
  );
}
const make = () => screen.getByRole("button", { name: /^make/ });

afterEach(() => {
  cleanup();
  f.upload.mockReset();
  f.session.data = { session: { activeOrganizationId: "org-1" } };
});

describe("TableMergeDialog", () => {
  it("previews the first row and saves one named document per row into one new folder", async () => {
    f.upload.mockResolvedValue({});
    show(rows);
    fireEvent.change(screen.getByLabelText("template"), {
      target: { value: "Dear {{Name}}, you passed {{Course}}." },
    });
    expect(screen.getByText("Dear Ada, you passed Maths.")).toBeTruthy();
    const status = screen.getByRole("status");

    fireEvent.click(make());

    const link = await screen.findByRole("link", { name: "openFolder" });
    expect(document.activeElement).toBe(link);
    // The same live region that existed before the run now says the result.
    expect(screen.getByRole("status")).toBe(status);
    expect(status.textContent).toContain('done {"count":2');
    // The result replaces the setup text, and names the new folder.
    const dialog = screen.getByRole("dialog");
    expect(dialog.getAttribute("aria-describedby")).toBeTruthy();
    const description = document.getElementById(
      dialog.getAttribute("aria-describedby") ?? "",
    );
    expect(description?.textContent).toMatch(/^done .*"folder":"Course - 2026/);
    expect(f.upload).toHaveBeenCalledTimes(2);
    const [file, options] = f.upload.mock.calls[1];
    expect(file.name).toBe("Grace.md");
    expect(await file.text()).toBe("Dear Grace, you passed Physics.");
    expect(options).toMatchObject({ scope: "org", organizationId: "org-1" });
    expect(options.folder).toMatch(
      /^Course - 2026 folder \d{4}-\d\d-\d\d \d\d\.\d\d\.\d\d$/,
    );
    expect(f.upload.mock.calls[0][1].folder).toBe(options.folder);
    expect(link.getAttribute("href")).toBe(
      `/drive?view=workspace&folder=${encodeURIComponent(options.folder)}`,
    );
  });

  it("blocks a placeholder that names no column", () => {
    show(rows);
    fireEvent.change(screen.getByLabelText("template"), {
      target: { value: "Hi {{Nmae}}" },
    });
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Nmae");
    const field = screen.getByLabelText("template");
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(field.getAttribute("aria-describedby")).toContain(alert.id);
    // The error sits right under the field it is about.
    expect(field.nextElementSibling).toBe(alert);
    expect(make().hasAttribute("disabled")).toBe(true);
  });

  it("names the rows that failed and still saves the rest", async () => {
    f.upload.mockRejectedValueOnce(new Error("x")).mockResolvedValue({});
    show(rows);
    fireEvent.click(make());
    await screen.findByRole("link", { name: "openFolder" });
    expect(screen.getByRole("alert").textContent).toContain("Ada.md");
    expect(screen.getByRole("status").textContent).toContain('"count":1');
  });

  it("offers no folder and keeps the form to try again when nothing saved", async () => {
    f.upload.mockRejectedValue(new Error("x"));
    show(rows);
    fireEvent.click(make());
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain("Grace.md"),
    );
    expect(screen.queryByRole("link", { name: "openFolder" })).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("");
    expect(make().hasAttribute("disabled")).toBe(false);
  });

  it("waits for the session before it can save, so files land in the right workspace", () => {
    f.session.data = undefined;
    show(rows);
    expect(make().hasAttribute("disabled")).toBe(true);
  });

  it("says it is loading, and asks to narrow the rows when there are too many", () => {
    show(undefined);
    expect(screen.getByText("loading")).toBeTruthy();
    cleanup();
    show(null);
    expect(screen.getByText(/^tooMany/)).toBeTruthy();
    expect(screen.queryByLabelText("template")).toBeNull();
  });
});
