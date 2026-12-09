import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TestQueryProvider } from "@/test/query-provider";

const uploadDriveFile = vi.fn();

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));
vi.mock("@/lib/utils/drive-file-upload.client", () => ({
  uploadDriveFile: (...args: unknown[]) => uploadDriveFile(...args),
  isDriveFileUploadDuplicate: (error: unknown) =>
    error instanceof Error && error.message === "duplicate",
}));
vi.mock("@/app/drive/tables/table-create-dialog", () => ({
  TableCreateDialog: ({
    sourceFile,
    workspaceId,
  }: {
    sourceFile: { url: string; name: string; kind: string };
    workspaceId: string | null;
  }) => (
    <button type="button" data-url={sourceFile.url} data-ws={workspaceId}>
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
    expect(table.dataset.url).toBe(
      "/api/drive/files/r1/content?scope=org&organizationId=o1",
    );
    expect(screen.getByText("leads.csv")).toBeTruthy();
    expect(screen.getByText("can.table")).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "showInFiles" }).getAttribute("href"),
    ).toBe("/drive?view=workspace");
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
});
