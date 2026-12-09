import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TestQueryProvider } from "@/test/query-provider";

const uploadDriveFile = vi.fn();
const listDriveItems = vi.fn();

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));
vi.mock("@/lib/utils/drive-file-upload.client", () => ({
  uploadDriveFile: (...args: unknown[]) => uploadDriveFile(...args),
  isDriveFileUploadDuplicate: (error: unknown) =>
    error instanceof Error && error.message === "duplicate",
}));
vi.mock("@/lib/utils/drive-file-list.client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  listDriveItems: (...args: unknown[]) => listDriveItems(...args),
}));
vi.mock("@/app/drive/components/drive-make-transcript", () => ({
  DriveMakeTranscript: ({ pathname }: { pathname: string }) => (
    <button type="button">transcribe {pathname}</button>
  ),
}));
vi.mock("@/app/drive/tables/table-create-dialog", () => ({
  TableCreateDialog: ({
    sourceFile,
    workspaceId,
    labelled,
  }: {
    sourceFile: { url: string; name: string; kind: string };
    workspaceId: string | null;
    labelled?: boolean;
  }) => (
    <button
      type="button"
      data-url={sourceFile.url}
      data-ws={workspaceId}
      data-labelled={String(Boolean(labelled))}
    >
      table {sourceFile.kind}
    </button>
  ),
}));
vi.mock("@/app/drive/components/drive-file-viewer", () => ({
  DriveFileViewer: ({ file }: { file: { displayName: string } }) => (
    <div role="dialog">viewer {file.displayName}</div>
  ),
}));

import { HomeFileDrop } from "./home-file-drop.client";
import { homeFileKind } from "./home-file-kind";

function drop(file: File) {
  fireEvent.drop(screen.getByText("hint").parentElement as HTMLElement, {
    dataTransfer: { files: [file] },
  });
}

function renderDrop(organizationId: string | null = null) {
  render(
    <TestQueryProvider>
      <HomeFileDrop organizationId={organizationId} />
    </TestQueryProvider>,
  );
}

describe("homeFileKind", () => {
  it("names what Sokosumi can do with each kind of file", () => {
    expect(homeFileKind("leads.csv", "text/csv")).toBe("table");
    expect(homeFileKind("plan.xlsx", null)).toBe("table");
    expect(homeFileKind("notes.md", "text/markdown")).toBe("document");
    expect(homeFileKind("team.jpg", "image/jpeg")).toBe("image");
    expect(homeFileKind("call.m4a", "audio/mp4")).toBe("recording");
    expect(homeFileKind("deck.pdf", "application/pdf")).toBe("file");
  });
});

describe("HomeFileDrop", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("saves a dropped CSV to the workspace's Files and offers it as a Table", async () => {
    uploadDriveFile.mockResolvedValue({
      pathname: "org/o1/leads.csv",
      fileUrl: null,
      resourceId: "r1",
    });
    renderDrop("o1");
    drop(new File(["a,b"], "leads.csv", { type: "text/csv" }));

    const table = await screen.findByRole("button", { name: "table csv" });
    expect(uploadDriveFile.mock.calls[0]?.[1]).toEqual({
      scope: "org",
      organizationId: "o1",
    });
    // Its label shows on phones too.
    expect(table.dataset.labelled).toBe("true");
    expect(table.dataset.url).toBe(
      "/api/drive/files/r1/content?scope=org&organizationId=o1",
    );
    expect(screen.getByText("leads.csv")).toBeTruthy();
    expect(screen.getByText("can.table")).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "showInFiles" }).getAttribute("href"),
    ).toBe("/drive/files/r1");
  });

  it("opens a Markdown file as its Document", async () => {
    uploadDriveFile.mockResolvedValue({
      pathname: "p",
      fileUrl: null,
      resourceId: "d1",
    });
    renderDrop();
    drop(new File(["# Hi"], "notes.md", { type: "text/markdown" }));

    const link = await screen.findByRole("link", { name: "openAsDocument" });
    expect(link.getAttribute("href")).toBe("/documents/d1");
  });

  it("opens any other file in the Files viewer, where its actions are", async () => {
    uploadDriveFile.mockResolvedValue({
      pathname: "p",
      fileUrl: null,
      resourceId: "i1",
    });
    renderDrop();
    drop(new File(["x"], "team.jpg", { type: "image/jpeg" }));

    fireEvent.click(await screen.findByRole("button", { name: "open" }));
    expect(screen.getByRole("dialog").textContent).toBe("viewer team.jpg");
    expect(screen.getByText("can.image")).toBeTruthy();
  });

  it("says when the name is taken, and starts over on Bring another file", async () => {
    uploadDriveFile.mockRejectedValueOnce(new Error("duplicate"));
    renderDrop();
    drop(new File(["x"], "deck.pdf", { type: "application/pdf" }));
    await screen.findByText("duplicate");

    uploadDriveFile.mockResolvedValue({
      pathname: "p",
      fileUrl: null,
      resourceId: "f1",
    });
    drop(new File(["x"], "deck2.pdf", { type: "application/pdf" }));
    fireEvent.click(await screen.findByRole("button", { name: "another" }));
    await waitFor(() => expect(screen.getByText("hint")).toBeTruthy());
  });

  it("offers Transcribe on the card for a recording", async () => {
    uploadDriveFile.mockResolvedValue({
      pathname: "me/call.m4a",
      fileUrl: null,
      resourceId: "a1",
    });
    renderDrop();
    drop(new File(["x"], "call.m4a", { type: "audio/mp4" }));

    await screen.findByRole("button", { name: "transcribe me/call.m4a" });
    expect(screen.queryByRole("button", { name: "open" })).toBeNull();
    // The Transcript panel says what Transcribe does; the card does not repeat it.
    expect(screen.queryByText("can.recording")).toBeNull();
  });

  it("moves focus to the saved file, and back to Choose a file on Bring another file", async () => {
    uploadDriveFile.mockResolvedValue({
      pathname: "p",
      fileUrl: null,
      resourceId: "f1",
    });
    renderDrop();
    drop(new File(["x"], "deck.pdf", { type: "application/pdf" }));

    const saved = await screen.findByTestId("home-file-saved");
    await waitFor(() => expect(document.activeElement).toBe(saved));
    fireEvent.click(screen.getByRole("button", { name: "another" }));
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "choose" }),
      ),
    );
  });

  it("finds the catalog id in Files when the upload did not return one", async () => {
    uploadDriveFile.mockResolvedValue({
      pathname: "me/deck.pdf",
      fileUrl: null,
    });
    listDriveItems.mockResolvedValue([
      { type: "file", pathname: "me/other.pdf", resourceId: "x" },
      { type: "file", pathname: "me/deck.pdf", resourceId: "f9" },
    ]);
    renderDrop();
    drop(new File(["x"], "deck.pdf", { type: "application/pdf" }));

    await screen.findByRole("button", { name: "open" });
    expect(listDriveItems.mock.calls[0]?.[0]).toMatchObject({
      scope: "me",
      q: "deck.pdf",
      includeCatalogMetadata: true,
    });
    expect(
      screen.getByRole("link", { name: "showInFiles" }).getAttribute("href"),
    ).toBe("/drive/files/f9");
  });

  it("says the file is still being indexed, and checks again on request", async () => {
    uploadDriveFile.mockResolvedValue({
      pathname: "me/deck.pdf",
      fileUrl: null,
    });
    listDriveItems.mockResolvedValueOnce([]);
    renderDrop();
    drop(new File(["x"], "deck.pdf", { type: "application/pdf" }));

    await screen.findByText("indexing");
    expect(screen.queryByRole("button", { name: "open" })).toBeNull();
    listDriveItems.mockResolvedValueOnce([
      { type: "file", pathname: "me/deck.pdf", resourceId: "f9" },
    ]);
    fireEvent.click(screen.getByRole("button", { name: "checkAgain" }));
    await screen.findByRole("button", { name: "open" });
  });

  it("drops a late Check again answer once the card was dismissed", async () => {
    uploadDriveFile.mockResolvedValue({
      pathname: "me/deck.pdf",
      fileUrl: null,
    });
    listDriveItems.mockResolvedValueOnce([]);
    renderDrop();
    drop(new File(["x"], "deck.pdf", { type: "application/pdf" }));
    await screen.findByText("indexing");

    let answer: (items: unknown[]) => void = () => {};
    listDriveItems.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "checkAgain" }));
    fireEvent.click(screen.getByRole("button", { name: "another" }));
    await act(async () => {
      answer([{ type: "file", pathname: "me/deck.pdf", resourceId: "f9" }]);
    });

    expect(screen.getByText("hint")).toBeTruthy();
    expect(screen.queryByText("deck.pdf")).toBeNull();
  });

  it("keeps keyboard focus on the saved file when Check again finds it", async () => {
    uploadDriveFile.mockResolvedValue({
      pathname: "me/deck.pdf",
      fileUrl: null,
    });
    listDriveItems.mockResolvedValueOnce([]);
    renderDrop();
    drop(new File(["x"], "deck.pdf", { type: "application/pdf" }));
    const check = await screen.findByRole("button", { name: "checkAgain" });
    check.focus();

    listDriveItems.mockResolvedValueOnce([
      { type: "file", pathname: "me/deck.pdf", resourceId: "f9" },
    ]);
    fireEvent.click(check);
    await screen.findByRole("button", { name: "open" });
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByTestId("home-file-saved"),
      ),
    );
  });
});
