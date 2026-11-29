import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DriveMakeTranscript } from "@/app/drive/components/drive-make-transcript";
import { DriveTranscriptError } from "@/lib/utils/file-search.client";

const mocks = vi.hoisted(() => ({
  transcribe: vi.fn(),
  push: vi.fn(),
  invalidate: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${Object.values(values).join(",")}` : key,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({}) }));
vi.mock("@/queries/drive", () => ({ invalidateDrive: mocks.invalidate }));
vi.mock("sonner", () => ({
  toast: { success: mocks.success, error: mocks.error },
}));
vi.mock("@/lib/utils/file-search.client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/utils/file-search.client")>()),
  transcribeDriveRecording: mocks.transcribe,
}));

const store = { scope: "me" } as const;
const PATH = "drive/users/u/Calls/Kickoff.m4a";

function renderButton(
  props: Partial<{ name: string; mimeType: string; sizeBytes: number }> = {},
) {
  return render(
    <DriveMakeTranscript
      pathname={PATH}
      name={props.name ?? "Kickoff.m4a"}
      mimeType={props.mimeType ?? "audio/m4a"}
      sizeBytes={props.sizeBytes ?? 1024}
      store={store}
    />,
  );
}

beforeEach(() => vi.clearAllMocks());

describe("DriveMakeTranscript", () => {
  it("shows only on recordings", () => {
    const { unmount } = renderButton({
      name: "deck.pdf",
      mimeType: "application/pdf",
    });
    expect(screen.queryByRole("button")).toBeNull();
    unmount();
    renderButton({ name: "clip.mp4", mimeType: "video/mp4" });
    expect(screen.getByRole("button", { name: "make" })).toBeVisible();
  });

  it("saves the transcript, refreshes Files and offers to open it", async () => {
    mocks.transcribe.mockResolvedValue({
      id: "res-9",
      name: "Kickoff transcript.md",
    });
    renderButton();
    fireEvent.click(screen.getByRole("button", { name: "make" }));
    expect(screen.getByRole("button", { name: "pending" })).toBeDisabled();
    await waitFor(() => expect(mocks.success).toHaveBeenCalled());
    expect(mocks.transcribe).toHaveBeenCalledWith(PATH);
    expect(mocks.invalidate).toHaveBeenCalledWith({}, store);
    const [message, options] = mocks.success.mock.calls[0];
    expect(message).toBe("saved:Kickoff transcript.md");
    options.action.onClick();
    expect(mocks.push).toHaveBeenCalledWith("/drive/files/res-9");
    expect(screen.getByRole("button", { name: "make" })).toBeEnabled();
  });

  it.each([
    [new DriveTranscriptError(409, null), "exists:10"],
    [new DriveTranscriptError(413, null), "tooLarge:10"],
    [new DriveTranscriptError(422, "no_speech"), "noSpeech:10"],
    [new DriveTranscriptError(500, null), "failed:10"],
    [new Error("offline"), "failed:10"],
  ])("says why it failed (%s)", async (error, message) => {
    mocks.transcribe.mockRejectedValue(error);
    renderButton();
    fireEvent.click(screen.getByRole("button", { name: "make" }));
    await waitFor(() => expect(mocks.error).toHaveBeenCalledWith(message));
    expect(mocks.success).not.toHaveBeenCalled();
  });

  it("stops a recording over the cap without calling Core", () => {
    renderButton({ sizeBytes: 10 * 1024 * 1024 + 1 });
    fireEvent.click(screen.getByRole("button", { name: "make" }));
    expect(mocks.error).toHaveBeenCalledWith("tooLarge:10");
    expect(mocks.transcribe).not.toHaveBeenCalled();
  });
});
