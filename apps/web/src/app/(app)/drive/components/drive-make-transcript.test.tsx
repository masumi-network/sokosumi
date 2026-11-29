import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DriveMakeTranscript } from "@/app/drive/components/drive-make-transcript";
import { DriveTranscriptError } from "@/lib/utils/file-search.client";

const mocks = vi.hoisted(() => ({
  transcribe: vi.fn(),
  invalidate: vi.fn(),
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${Object.values(values).join(",")}` : key,
}));
vi.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({}) }));
vi.mock("@/queries/drive", () => ({ invalidateDrive: mocks.invalidate }));
vi.mock("@/lib/utils/file-search.client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/utils/file-search.client")>()),
  transcribeDriveRecording: mocks.transcribe,
}));

const store = { scope: "me" } as const;
const PATH = "drive/users/u/Calls/Kickoff_call.m4a";

function renderPanel(
  props: Partial<{ name: string; mimeType: string; sizeBytes: number }> = {},
) {
  return render(
    <DriveMakeTranscript
      pathname={PATH}
      name={props.name ?? "Kickoff call.m4a"}
      mimeType={props.mimeType ?? "audio/x-m4a"}
      sizeBytes={props.sizeBytes ?? 1024}
      store={store}
    />,
  );
}

beforeEach(() => vi.clearAllMocks());

describe("DriveMakeTranscript", () => {
  it("shows only on recordings, by type or by name", () => {
    const { unmount } = renderPanel({
      name: "deck.pdf",
      mimeType: "application/pdf",
    });
    expect(screen.queryByRole("button")).toBeNull();
    unmount();
    renderPanel({ name: "clip.mp4", mimeType: "application/octet-stream" });
    expect(
      screen.getByRole("button", { name: "make" }),
    ).toHaveAccessibleDescription("hint:10");
  });

  it("saves by keyboard and links to the transcript in place", async () => {
    const user = userEvent.setup();
    const done = Promise.withResolvers<{ id: string; name: string }>();
    mocks.transcribe.mockReturnValue(done.promise);
    renderPanel();
    await user.tab();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("button", { name: "pending" })).toHaveAttribute(
      "aria-busy",
      "true",
    );
    done.resolve({ id: "res-9", name: "Kickoff call transcript.md" });
    const link = await screen.findByRole("link", { name: "open" });
    expect(link).toHaveAttribute("href", "/drive/files/res-9");
    expect(screen.getByRole("status")).toHaveTextContent(
      "saved:Kickoff call transcript.md",
    );
    expect(mocks.transcribe).toHaveBeenCalledWith(PATH);
    expect(mocks.invalidate).toHaveBeenCalledWith({}, store);
  });

  it("links to the transcript that is already there", async () => {
    mocks.transcribe.mockRejectedValue(
      new DriveTranscriptError(409, "transcript_exists", {
        id: "t-1",
        name: "Kickoff call transcript.md",
      }),
    );
    renderPanel();
    await userEvent.click(screen.getByRole("button", { name: "make" }));
    expect(await screen.findByRole("link", { name: "open" })).toHaveAttribute(
      "href",
      "/drive/files/t-1",
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "exists:Kickoff call transcript.md",
    );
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
    await userEvent.click(screen.getByRole("button", { name: "make" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(text);
    expect(screen.queryByRole("link")).toBeNull();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "make" })).toBeEnabled(),
    );
  });

  it("disables a recording over the cap and says why", () => {
    renderPanel({ sizeBytes: 10 * 1024 * 1024 + 1 });
    const button = screen.getByRole("button", { name: "make" });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription("tooLarge:10");
    expect(screen.getByText("tooLarge:10")).toBeVisible();
    expect(mocks.transcribe).not.toHaveBeenCalled();
  });
});
