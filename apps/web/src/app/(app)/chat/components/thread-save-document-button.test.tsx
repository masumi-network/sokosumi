import type { ChatRoomMessage } from "@sokosumi/core-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DriveFileUploadError } from "@/lib/utils/drive-file-upload.client";

import { ThreadSaveDocumentButton } from "./thread-save-document-button";

const listThreadMessagesActionMock = vi.fn();
const uploadDriveFileMock = vi.fn();
const pushMock = vi.fn();
const toastErrorMock = vi.fn();

vi.mock("@/app/chat/actions", () => ({
  listThreadMessagesAction: (...args: unknown[]) =>
    listThreadMessagesActionMock(...args),
}));

vi.mock("@/lib/utils/drive-file-upload.client", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/utils/drive-file-upload.client")
  >()),
  uploadDriveFile: (...args: unknown[]) => uploadDriveFileMock(...args),
}));

const getSessionMock = vi.fn();
vi.mock("@/lib/auth/auth.client", () => ({
  authClient: { getSession: (...args: unknown[]) => getSessionMock(...args) },
}));

vi.mock("@/queries/drive", () => ({ invalidateDrive: async () => {} }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock }),
}));

vi.mock("sonner", () => ({
  toast: { error: (...args: unknown[]) => toastErrorMock(...args) },
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
  useFormatter: () => ({ dateTime: () => "1 Dec 2026, 09:00" }),
}));

function message(
  id: string,
  content: string,
  createdAt = "2026-12-01T09:00:00Z",
): ChatRoomMessage {
  return {
    id,
    roomId: "room-1",
    parentMessageId: id === "parent" ? null : "parent",
    content,
    createdAt: new Date(createdAt),
    deletedAt: null,
    membership: null,
    groupNameChange: null,
    sender: { type: "user", user: { id: "u-1", name: "Ada" } },
  } as ChatRoomMessage;
}

const parent = message("parent", "Launch plan");

function renderButton() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ThreadSaveDocumentButton
        roomId="room-1"
        parentMessage={parent}
        coworkersById={new Map()}
      />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "saveDocument" }));
}

async function uploadedText(call: number): Promise<string> {
  return (uploadDriveFileMock.mock.calls[call]?.[0] as File).text();
}

const fetchMock = vi.fn();

function currentRoom(discoverability: string, organizationId = "org-1") {
  fetchMock.mockResolvedValue(
    new Response(
      JSON.stringify({
        data: {
          id: "room-1",
          kind: "channel",
          discoverability,
          organizationId,
        },
      }),
    ),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  currentRoom("public");
  getSessionMock.mockReset();
  getSessionMock.mockResolvedValue({
    data: { session: { activeOrganizationId: "org-1" } },
  });
  listThreadMessagesActionMock.mockReset();
  uploadDriveFileMock.mockReset();
  pushMock.mockReset();
  toastErrorMock.mockReset();
  listThreadMessagesActionMock
    .mockResolvedValueOnce({
      ok: true,
      value: {
        messages: [message("r2", "Second reply", "2026-12-01T09:20:00Z")],
        nextCursor: "older",
      },
    })
    .mockResolvedValueOnce({
      ok: true,
      value: {
        messages: [message("r1", "First reply", "2026-12-01T09:10:00Z")],
        nextCursor: null,
      },
    });
});

describe("ThreadSaveDocumentButton", () => {
  it("saves every reply, not only the loaded page, and opens the document", async () => {
    uploadDriveFileMock.mockResolvedValue({ resourceId: "doc-1" });

    renderButton();

    await waitFor(() =>
      expect(pushMock).toHaveBeenCalledWith("/documents/doc-1"),
    );
    expect(listThreadMessagesActionMock).toHaveBeenLastCalledWith(
      "room-1",
      "parent",
      { cursor: "older" },
    );
    const text = await uploadedText(0);
    expect(text.indexOf("First reply")).toBeLessThan(
      text.indexOf("Second reply"),
    );
    expect(uploadDriveFileMock.mock.calls[0]?.[1]).toEqual({
      scope: "org",
      organizationId: "org-1",
    });
  });

  it("tries a numbered name when the first name is taken", async () => {
    uploadDriveFileMock
      .mockRejectedValueOnce(new DriveFileUploadError("duplicate", "taken"))
      .mockResolvedValueOnce({ resourceId: "doc-2" });

    renderButton();

    await waitFor(() =>
      expect(pushMock).toHaveBeenCalledWith("/documents/doc-2"),
    );
    expect((uploadDriveFileMock.mock.calls[1]?.[0] as File).name).toMatch(
      /^Launch plan \d{4}-\d{2}-\d{2} \(2\)\.md$/,
    );
  });

  it("points to Files, without a second copy, when the saved file cannot be opened", async () => {
    uploadDriveFileMock.mockResolvedValue({
      pathname: "drive/organizations/org-1/Launch plan.md",
      fileUrl: null,
    });

    renderButton();

    await waitFor(() =>
      expect(toastErrorMock).toHaveBeenCalledWith(
        "saveDocumentNotOpened",
        expect.objectContaining({
          action: expect.objectContaining({ label: "openFiles" }),
        }),
      ),
    );
    expect(uploadDriveFileMock).toHaveBeenCalledTimes(1);
    expect(pushMock).not.toHaveBeenCalled();
    toastErrorMock.mock.calls[0]?.[1].action.onClick();
    expect(pushMock).toHaveBeenCalledWith("/drive?view=workspace");
  });

  it("saves nothing when the channel turned private after the thread opened", async () => {
    currentRoom("private");

    renderButton();

    await waitFor(() =>
      expect(toastErrorMock).toHaveBeenCalledWith("saveDocumentNotAllowed"),
    );
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/chat/rooms?roomId=room-1",
      expect.objectContaining({ cache: "no-store" }),
    );
    expect(uploadDriveFileMock).not.toHaveBeenCalled();
    expect(pushMock).not.toHaveBeenCalled();
  });

  it("saves nothing after a switch to another workspace", async () => {
    getSessionMock.mockResolvedValue({
      data: { session: { activeOrganizationId: "org-2" } },
    });

    renderButton();

    await waitFor(() =>
      expect(toastErrorMock).toHaveBeenCalledWith("saveDocumentNotAllowed"),
    );
    expect(uploadDriveFileMock).not.toHaveBeenCalled();
  });

  it("says so and stays in chat when the thread cannot be loaded", async () => {
    listThreadMessagesActionMock.mockReset();
    listThreadMessagesActionMock.mockResolvedValue({ ok: false });

    renderButton();

    await waitFor(() =>
      expect(toastErrorMock).toHaveBeenCalledWith("saveDocumentFailed"),
    );
    expect(uploadDriveFileMock).not.toHaveBeenCalled();
    expect(pushMock).not.toHaveBeenCalled();
  });
});
