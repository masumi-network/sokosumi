import type { DataTable, TableRow } from "@sokosumi/core-client";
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

const f = vi.hoisted(() => ({ upload: vi.fn() }));
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
}));
vi.mock("@/lib/auth/auth.client", () => ({
  useSession: () => ({ data: { session: { activeOrganizationId: "org-1" } } }),
}));
vi.mock("@/lib/utils/drive-file-upload.client", () => ({
  uploadDriveFile: f.upload,
}));

const table = {
  id: "t1",
  title: "Course / 2026",
  columns: [
    { id: "c1", name: "Name", type: "text", options: [] },
    { id: "c2", name: "Course", type: "text", options: [] },
  ],
} as unknown as DataTable;
const rows = [
  { id: "r1", values: { c1: "Ada", c2: "Maths" } },
  { id: "r2", values: { c1: "Grace", c2: "Physics" } },
] as unknown as TableRow[];

function show(list: TableRow[] | null) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TableMergeDialog table={table} rows={list} onClose={vi.fn()} />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  f.upload.mockReset();
});

describe("TableMergeDialog", () => {
  it("previews the first row and saves one named document per row into one new folder", async () => {
    f.upload.mockResolvedValue({});
    show(rows);
    fireEvent.change(screen.getByLabelText("template"), {
      target: { value: "Dear {{Name}}, you passed {{Course}}." },
    });
    expect(screen.getByText("Dear Ada, you passed Maths.")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /^make/ }));

    await waitFor(() =>
      expect(screen.getByRole("link", { name: "openFolder" })).toBeTruthy(),
    );
    expect(f.upload).toHaveBeenCalledTimes(2);
    const [file, options] = f.upload.mock.calls[1];
    expect(file.name).toBe("Grace.md");
    expect(await file.text()).toBe("Dear Grace, you passed Physics.");
    expect(options).toMatchObject({ scope: "org", organizationId: "org-1" });
    expect(options.folder).toMatch(
      /^Course - 2026 folder \d{4}-\d\d-\d\d \d\d\.\d\d$/,
    );
    expect(f.upload.mock.calls[0][1].folder).toBe(options.folder);
    expect(
      screen.getByRole("link", { name: "openFolder" }).getAttribute("href"),
    ).toBe(
      `/drive?view=workspace&folder=${encodeURIComponent(options.folder)}`,
    );
  });

  it("blocks a placeholder that names no column", () => {
    show(rows);
    fireEvent.change(screen.getByLabelText("template"), {
      target: { value: "Hi {{Nmae}}" },
    });
    expect(screen.getByRole("alert").textContent).toContain("Nmae");
    expect(
      screen.getByRole("button", { name: /^make/ }).hasAttribute("disabled"),
    ).toBe(true);
  });

  it("names the rows that failed and still saves the rest", async () => {
    f.upload.mockRejectedValueOnce(new Error("x")).mockResolvedValue({});
    show(rows);
    fireEvent.click(screen.getByRole("button", { name: /^make/ }));
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain("Ada.md"),
    );
    expect(screen.getByText(/^done/).textContent).toContain('"count":1');
  });

  it("asks to narrow the rows when there are more than one run makes", () => {
    show(null);
    expect(screen.getByText(/^tooMany/)).toBeTruthy();
    expect(screen.queryByLabelText("template")).toBeNull();
  });
});
