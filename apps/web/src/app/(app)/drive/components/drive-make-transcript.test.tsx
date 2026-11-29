import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DriveMakeTranscript } from "@/app/drive/components/drive-make-transcript";
import { DriveTranscriptError } from "@/lib/utils/file-search.client";

const mocks = vi.hoisted(() => ({
  transcribe: vi.fn(),
  lookup: vi.fn(),
  invalidate: vi.fn(),
  copy: vi.fn(),
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${Object.values(values).join(",")}` : key,
}));
vi.mock("@/queries/drive", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/queries/drive")>()),
  invalidateDrive: mocks.invalidate,
}));
vi.mock("@/lib/utils/file-search.client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/utils/file-search.client")>()),
  transcribeDriveRecording: mocks.transcribe,
  fetchFolderFile: mocks.lookup,
}));

const store = { scope: "me" } as const;
const PATH = "drive/users/u/Calls/Kickoff_call.m4a";
const TEXT = "We agreed to ship on Friday.\nAnna owns the launch post.";

function renderPanel(
  props: Partial<{ name: string; mimeType: string; sizeBytes: number }> = {},
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <DriveMakeTranscript
        pathname={PATH}
        name={props.name ?? "Kickoff call.m4a"}
        mimeType={props.mimeType ?? "audio/x-m4a"}
        sizeBytes={props.sizeBytes ?? 1024}
        store={store}
      />
    </QueryClientProvider>,
  );
  return { ...view, client };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.lookup.mockResolvedValue(null);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(TEXT)),
  );
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText: mocks.copy },
    configurable: true,
  });
});

describe("DriveMakeTranscript", () => {
  it("shows only on recordings, by type or by name", async () => {
    const { unmount } = renderPanel({
      name: "deck.pdf",
      mimeType: "application/pdf",
    });
    expect(screen.queryByRole("region")).toBeNull();
    expect(mocks.lookup).not.toHaveBeenCalled();
    unmount();
    renderPanel({ name: "clip.mp4", mimeType: "application/octet-stream" });
    expect(
      await screen.findByRole("button", { name: "make" }),
    ).toHaveAccessibleDescription("hint:10");
  });

  it("shows the transcript beside the recording, with Copy and Open in Files", async () => {
    mocks.lookup.mockResolvedValue({
      id: "t-1",
      displayName: "Kickoff call transcript.md",
      sizeBytes: 60,
    });
    renderPanel();
    expect(
      await screen.findByRole("region", { name: "text" }),
    ).toHaveTextContent("We agreed to ship on Friday.");
    expect(mocks.lookup).toHaveBeenCalledWith(
      expect.objectContaining({
        store,
        folder: "Calls",
        name: "Kickoff call transcript.md",
        pathname: "drive/users/u/Calls/Kickoff_call transcript.md",
      }),
    );
    expect(fetch).toHaveBeenCalledWith(
      "/api/drive/files/t-1/content?scope=me",
      expect.anything(),
    );
    expect(screen.getByRole("link", { name: "openInFiles" })).toHaveAttribute(
      "href",
      "/drive/files/t-1",
    );
    expect(screen.queryByRole("button", { name: "make" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "copy" }));
    expect(mocks.copy).toHaveBeenCalledWith(TEXT);
  });

  it("also looks the transcript up by its stored name when the shown name differs", async () => {
    mocks.lookup.mockImplementation(async ({ name }: { name: string }) =>
      name === "Kickoff_call transcript.md"
        ? { id: "t-2", displayName: name, sizeBytes: 60, contentRevision: 1 }
        : null,
    );
    renderPanel();
    expect(
      await screen.findByRole("region", { name: "text" }),
    ).toHaveTextContent("We agreed to ship on Friday.");
    expect(mocks.lookup).toHaveBeenCalledTimes(2);
    expect(mocks.lookup).toHaveBeenLastCalledWith(
      expect.objectContaining({
        name: "Kickoff_call transcript.md",
        pathname: "drive/users/u/Calls/Kickoff_call transcript.md",
      }),
    );
  });

  it("transcribes by keyboard and shows the text in place", async () => {
    const user = userEvent.setup();
    const done = Promise.withResolvers<{ id: string; name: string }>();
    mocks.transcribe.mockReturnValue(done.promise);
    renderPanel();
    await screen.findByRole("button", { name: "make" });
    await user.tab();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("button", { name: "pending" })).toHaveAttribute(
      "aria-busy",
      "true",
    );
    done.resolve({ id: "res-9", name: "Kickoff call transcript.md" });
    expect(
      await screen.findByRole("region", { name: "text" }),
    ).toHaveTextContent("Anna owns the launch post.");
    expect(screen.getByRole("status")).toHaveTextContent(
      "saved:Kickoff call transcript.md",
    );
    expect(screen.getByRole("link", { name: "openInFiles" })).toHaveAttribute(
      "href",
      "/drive/files/res-9",
    );
    expect(mocks.transcribe).toHaveBeenCalledWith(PATH);
    expect(mocks.invalidate).toHaveBeenCalledWith(expect.anything(), store);
  });

  it("shows the transcript that is already there", async () => {
    mocks.transcribe.mockRejectedValue(
      new DriveTranscriptError(409, "transcript_exists", {
        id: "t-1",
        name: "Kickoff call transcript.md",
      }),
    );
    const user = userEvent.setup();
    renderPanel();
    await screen.findByRole("button", { name: "make" });
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    await user.tab();
    await user.keyboard("{Enter}");
    expect(
      await screen.findByRole("region", { name: "text" }),
    ).toHaveTextContent("We agreed to ship on Friday.");
    expect(screen.getByRole("status")).toHaveTextContent(
      "exists:Kickoff call transcript.md",
    );
  });

  it("shows the replaced text when the transcript changes while open", async () => {
    mocks.lookup.mockResolvedValue({
      id: "t-1",
      displayName: "Kickoff call transcript.md",
      sizeBytes: 60,
      contentRevision: 1,
    });
    const { client } = renderPanel();
    await screen.findByText(/ship on Friday/);
    mocks.lookup.mockResolvedValue({
      id: "t-1",
      displayName: "Kickoff call transcript.md",
      sizeBytes: 60,
      contentRevision: 2,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("Moved to Monday.")),
    );
    await client.invalidateQueries();
    await waitFor(() =>
      expect(screen.getByRole("region", { name: "text" })).toHaveTextContent(
        "Moved to Monday.",
      ),
    );
    await userEvent.click(screen.getByRole("button", { name: "copy" }));
    expect(mocks.copy).toHaveBeenCalledWith("Moved to Monday.");
  });

  it("says when it cannot check for a transcript, and retries", async () => {
    mocks.lookup.mockRejectedValueOnce(new Error("offline"));
    renderPanel();
    expect(await screen.findByRole("alert")).toHaveTextContent("lookupFailed");
    expect(screen.queryByRole("button", { name: "make" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "retry" }));
    expect(await screen.findByRole("button", { name: "make" })).toBeVisible();
  });

  it("links out when the transcript cannot be read here", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 500 })),
    );
    mocks.lookup.mockResolvedValue({
      id: "t-1",
      displayName: "Kickoff call transcript.md",
      sizeBytes: 60,
    });
    renderPanel();
    expect(await screen.findByText("loadFailed")).toBeVisible();
    expect(screen.getByRole("link", { name: "openInFiles" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "copy" })).toBeNull();
  });

  it.each([
    [new DriveTranscriptError(409, "transcript_exists"), "taken:10"],
    [new DriveTranscriptError(413, null), "tooLarge:10"],
    [new DriveTranscriptError(422, "no_speech"), "noSpeech:10"],
    [new DriveTranscriptError(500, null), "failed:10"],
    [new Error("offline"), "failed:10"],
  ])("says why it failed and lets the user retry (%s)", async (error, text) => {
    mocks.transcribe.mockRejectedValue(error);
    renderPanel();
    await userEvent.click(await screen.findByRole("button", { name: "make" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(text);
    expect(screen.queryByRole("link")).toBeNull();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "make" })).toBeEnabled(),
    );
  });

  it("disables a recording over the cap and says why", async () => {
    renderPanel({ sizeBytes: 10 * 1024 * 1024 + 1 });
    const button = await screen.findByRole("button", { name: "make" });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription("tooLarge:10");
    expect(screen.getByText("tooLarge:10")).toBeVisible();
    expect(mocks.transcribe).not.toHaveBeenCalled();
  });
});
