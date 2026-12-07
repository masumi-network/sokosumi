import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
}));
const api = vi.hoisted(() => ({
  combineDrivePdfs: vi.fn(),
  combineDriveDocuments: vi.fn(),
}));
vi.mock("@/lib/utils/file-search.client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/utils/file-search.client")>()),
  ...api,
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
const save = vi.hoisted(() => ({ saveBlob: vi.fn() }));
vi.mock("@/lib/files-archive", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/files-archive")>()),
  ...save,
}));
const router = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

import { DriveCombineError } from "@/lib/utils/file-search.client";
import { DriveCombineDialog } from "./drive-combine-dialog";

const files = [
  { pathname: "drive/users/u/Pack/a.pdf", name: "a.pdf" },
  { pathname: "drive/users/u/Pack/b.pdf", name: "b.pdf" },
];

describe("DriveCombineDialog", () => {
  beforeEach(() => vi.clearAllMocks());

  it("downloads the files combined in the order the reader set", async () => {
    const pdf = new Blob(["%PDF"], { type: "application/pdf" });
    api.combineDrivePdfs.mockResolvedValue(pdf);
    const onOpenChange = vi.fn();
    render(
      <DriveCombineDialog
        kind="pdf"
        files={files}
        onOpenChange={onOpenChange}
        onCloseFocus={() => {}}
      />,
    );

    await userEvent.click(
      screen.getByRole("button", { name: 'moveDown {"name":"a.pdf"}' }),
    );
    const name = screen.getByLabelText("nameLabel");
    await userEvent.clear(name);
    await userEvent.type(name, "Pack");
    await userEvent.click(screen.getByRole("button", { name: "download" }));

    expect(api.combineDrivePdfs).toHaveBeenCalledWith({
      pathnames: [files[1].pathname, files[0].pathname],
      filename: "Pack",
    });
    expect(save.saveBlob).toHaveBeenCalledWith(pdf, "Pack.pdf");
    expect(toast.success).toHaveBeenCalledWith(
      'downloaded {"name":"Pack.pdf"}',
    );
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("keeps the dialog open and names the file that could not be read", async () => {
    api.combineDrivePdfs.mockRejectedValue(
      new DriveCombineError(422, "unreadable_pdf", "b.pdf"),
    );
    const onOpenChange = vi.fn();
    render(
      <DriveCombineDialog
        kind="pdf"
        files={files}
        onOpenChange={onOpenChange}
        onCloseFocus={() => {}}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: "download" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      'unreadable {"name":"b.pdf"}',
    );
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(save.saveBlob).not.toHaveBeenCalled();
  });

  it("keeps a name that already ends in .pdf and makes it safe to save", async () => {
    api.combineDrivePdfs.mockResolvedValue(new Blob(["%PDF"]));
    render(
      <DriveCombineDialog
        kind="pdf"
        files={files}
        onOpenChange={() => {}}
        onCloseFocus={() => {}}
      />,
    );

    const name = screen.getByLabelText("nameLabel");
    await userEvent.clear(name);
    await userEvent.type(name, "Q3/Board.PDF");
    await userEvent.click(screen.getByRole("button", { name: "download" }));

    expect(save.saveBlob).toHaveBeenCalledWith(
      expect.any(Blob),
      "Q3-Board.PDF",
    );
  });

  it("cannot be dismissed while the download is being made", async () => {
    let finish: (pdf: Blob) => void = () => {};
    api.combineDrivePdfs.mockReturnValue(
      new Promise<Blob>((resolve) => {
        finish = resolve;
      }),
    );
    const onOpenChange = vi.fn();
    render(
      <DriveCombineDialog
        kind="pdf"
        files={files}
        onOpenChange={onOpenChange}
        onCloseFocus={() => {}}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: "download" }));
    await userEvent.keyboard("{Escape}");

    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();

    finish(new Blob(["%PDF"]));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it("explains the limit when the PDFs are too complex", async () => {
    api.combineDrivePdfs.mockRejectedValue(
      new DriveCombineError(413, "too_complex", "big.pdf"),
    );
    render(
      <DriveCombineDialog
        kind="pdf"
        files={files}
        onOpenChange={() => {}}
        onCloseFocus={() => {}}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: "download" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      'tooComplex {"name":"big.pdf"}',
    );
  });

  it("hands focus back when the dialog closes", async () => {
    const onCloseFocus = vi.fn();
    const { rerender } = render(
      <DriveCombineDialog
        kind="pdf"
        files={files}
        onOpenChange={() => {}}
        onCloseFocus={onCloseFocus}
      />,
    );
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    rerender(
      <DriveCombineDialog
        kind="pdf"
        files={null}
        onOpenChange={() => {}}
        onCloseFocus={onCloseFocus}
      />,
    );

    await waitFor(() => expect(onCloseFocus).toHaveBeenCalled());
  });

  it("keeps keyboard focus on the moved file when it reaches the end", async () => {
    render(
      <DriveCombineDialog
        kind="pdf"
        files={files}
        onOpenChange={() => {}}
        onCloseFocus={() => {}}
      />,
    );

    screen.getByRole("button", { name: 'moveDown {"name":"a.pdf"}' }).focus();
    await userEvent.keyboard("{Enter}");

    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: 'moveUp {"name":"a.pdf"}' }),
    );
  });

  describe("Documents", () => {
    const notes = [
      { pathname: "drive/users/u/Notes/a.md", name: "a.md" },
      { pathname: "drive/users/u/Notes/b.md", name: "b.md" },
    ];

    it("saves the Documents combined in the order set and opens the new one", async () => {
      api.combineDriveDocuments.mockResolvedValue("doc-9");
      const onOpenChange = vi.fn();
      const onCreated = vi.fn();
      render(
        <DriveCombineDialog
          kind="document"
          files={notes}
          onCreated={onCreated}
          onOpenChange={onOpenChange}
          onCloseFocus={() => {}}
        />,
      );

      await userEvent.click(
        screen.getByRole("button", { name: 'moveUp {"name":"b.md"}' }),
      );
      await userEvent.click(screen.getByRole("button", { name: "create" }));

      expect(api.combineDriveDocuments).toHaveBeenCalledWith({
        pathnames: [notes[1].pathname, notes[0].pathname],
        filename: "defaultName",
      });
      expect(onCreated).toHaveBeenCalled();
      expect(router.push).toHaveBeenCalledWith("/documents/doc-9");
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });

    it("keeps the dialog open and says the name is taken", async () => {
      api.combineDriveDocuments.mockRejectedValue(
        new DriveCombineError(409, "name_taken", "Combined.md"),
      );
      const onOpenChange = vi.fn();
      render(
        <DriveCombineDialog
          kind="document"
          files={notes}
          onOpenChange={onOpenChange}
          onCloseFocus={() => {}}
        />,
      );

      await userEvent.click(screen.getByRole("button", { name: "create" }));

      expect(await screen.findByRole("alert")).toHaveTextContent(
        'duplicate {"name":"Combined.md"}',
      );
      const field = screen.getByLabelText("nameLabel");
      expect(field).toHaveAttribute("aria-invalid", "true");
      expect(onOpenChange).not.toHaveBeenCalled();

      await userEvent.type(field, " 2");
      expect(field).not.toHaveAttribute("aria-invalid");
    });

    it("names a source that is gone, without marking the name", async () => {
      api.combineDriveDocuments.mockRejectedValue(
        new DriveCombineError(404, null, "b.md"),
      );
      render(
        <DriveCombineDialog
          kind="document"
          files={notes}
          onOpenChange={() => {}}
          onCloseFocus={() => {}}
        />,
      );

      await userEvent.click(screen.getByRole("button", { name: "create" }));

      expect(await screen.findByRole("alert")).toHaveTextContent(
        'unreadable {"name":"b.md"}',
      );
      expect(screen.getByLabelText("nameLabel")).not.toHaveAttribute(
        "aria-invalid",
      );
    });
  });
});
