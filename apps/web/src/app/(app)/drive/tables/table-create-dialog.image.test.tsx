import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TableCreateDialog } from "./table-create-dialog";

const f = vi.hoisted(() => ({
  create: vi.fn(),
  batch: vi.fn(),
  push: vi.fn(),
  read: vi.fn(),
}));
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: f.push }) }));
vi.mock("@/lib/services/data-table.client", () => ({
  dataTableService: {
    projects: () => Promise.resolve([]),
    create: f.create,
    batch: f.batch,
  },
}));
vi.mock("@/lib/utils/file-search.client", () => ({
  readDriveImageTable: f.read,
}));

const PATH = "drive/users/u/Price list.jpg";

function openPhoto() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TableCreateDialog
        workspaceId={null}
        sourceFile={{
          url: "/api/drive/files/res-1/content?scope=me",
          name: "Price list.jpg",
          kind: "image",
          pathname: PATH,
        }}
      />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "makeTable" }));
}

describe("TableCreateDialog from a photo in Files", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("shows every value read from the photo, then creates the Table", async () => {
    f.read.mockResolvedValue([
      ["Item", ""],
      ["Croissant", "3.50"],
      ["Tea", "2.80"],
    ]);
    openPhoto();

    const preview = await screen.findByRole("region", { name: "photoRows" });
    expect(f.read).toHaveBeenCalledWith(PATH, expect.any(AbortSignal));
    expect(within(preview).getByText("Croissant")).toBeTruthy();
    expect(within(preview).getByText("2.80")).toBeTruthy();
    expect(screen.getByLabelText("title")).toHaveValue("Price list");
    // A blank header gets a name, as an Excel sheet's does.
    const names = screen.getAllByLabelText("columnName");
    expect(names.map((input) => (input as HTMLInputElement).value)).toEqual([
      "Item",
      'untitledColumn {"number":2}',
    ]);
    // The photo is not a CSV: no picker to choose one instead.
    expect(screen.queryByLabelText("importCsv")).toBeNull();

    f.create.mockResolvedValue({ id: "table-1" });
    f.batch.mockResolvedValue({});
    fireEvent.click(screen.getByRole("button", { name: "create" }));
    await waitFor(() =>
      expect(f.push).toHaveBeenCalledWith("/drive/tables/table-1"),
    );
    expect(f.batch.mock.calls[0][1].insert).toHaveLength(2);
  });

  it.each([
    [{ status: 422, kind: "no_table" }, "imageNoTable"],
    [{ status: 413, kind: null }, "imageTooLarge"],
    [{ status: 404, kind: null }, "fileMissing"],
    [{ status: 500, kind: null }, "imageFailed"],
  ])("says why a photo gave no table (%o)", async (failure, message) => {
    f.read.mockRejectedValue(Object.assign(new Error("x"), failure));
    openPhoto();

    expect(await screen.findByText(message)).toBeTruthy();
    expect(screen.queryByLabelText("importCsv")).toBeNull();
    expect(screen.getByRole("button", { name: "create" })).toBeDisabled();
  });
});
