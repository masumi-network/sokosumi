import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ReadImageText } from "@/app/drive/components/read-image-text";
import { DriveTranscriptError } from "@/lib/utils/file-search.client";

const mocks = vi.hoisted(() => ({
  transcribe: vi.fn(),
  invalidate: vi.fn(),
  push: vi.fn(),
  toast: { success: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${Object.values(values).join(",")}` : key,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock("sonner", () => ({ toast: mocks.toast }));
vi.mock("@/queries/drive", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/queries/drive")>()),
  invalidateDrive: mocks.invalidate,
}));
vi.mock("@/lib/utils/file-search.client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/utils/file-search.client")>()),
  transcribeDriveRecording: mocks.transcribe,
}));

const PATH = "drive/users/u/Scans/Receipt.jpg";

function renderButton(
  props: Partial<{
    name: string;
    mimeType: string | null;
    sizeBytes: number;
  }> = {},
) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <ReadImageText
        pathname={PATH}
        name={props.name ?? "Receipt.jpg"}
        mimeType={props.mimeType === undefined ? "image/jpeg" : props.mimeType}
        sizeBytes={props.sizeBytes ?? 1024}
        store={{ scope: "me" }}
      />
    </QueryClientProvider>,
  );
}

beforeEach(() => vi.clearAllMocks());

describe("ReadImageText", () => {
  it("shows only on photos, screenshots and scans", () => {
    const { unmount } = renderButton({
      name: "logo.svg",
      mimeType: "image/svg+xml",
    });
    expect(screen.queryByRole("button")).toBeNull();
    unmount();
    renderButton({ name: "shot.png", mimeType: null });
    expect(screen.getByRole("button", { name: "make" })).toBeTruthy();
  });

  it("hides on an image stored without a readable extension", () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ReadImageText
          pathname="drive/users/u/Scans/receipt"
          name="receipt"
          mimeType="image/jpeg"
          sizeBytes={1024}
          store={{ scope: "me" }}
        />
      </QueryClientProvider>,
    );
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("saves the text and opens the new file", async () => {
    mocks.transcribe.mockResolvedValueOnce({
      id: "f_1",
      name: "Receipt text.md",
    });
    renderButton();
    await userEvent.click(screen.getByRole("button", { name: "make" }));
    await waitFor(() =>
      expect(mocks.push).toHaveBeenCalledWith("/drive/files/f_1"),
    );
    expect(mocks.transcribe).toHaveBeenCalledWith(PATH);
    expect(mocks.toast.success).toHaveBeenCalledWith(
      "saved:Receipt text.md,Receipt.jpg",
    );
    expect(mocks.invalidate).toHaveBeenCalled();
  });

  it("shows the request as busy at the button while it runs", async () => {
    mocks.transcribe.mockReturnValueOnce(new Promise(() => {}));
    renderButton();
    const button = screen.getByRole("button", { name: "make" });
    await userEvent.click(button);
    const busy = await screen.findByRole("button", { name: "pending" });
    expect(busy).toHaveAttribute("aria-busy", "true");
    expect(busy.querySelector(".animate-spin")).not.toBeNull();
  });

  it("opens the text file that is already there", async () => {
    mocks.transcribe.mockRejectedValueOnce(
      new DriveTranscriptError(409, "transcript_exists", {
        id: "f_2",
        name: "Receipt text.md",
      }),
    );
    renderButton();
    await userEvent.click(screen.getByRole("button", { name: "make" }));
    await waitFor(() =>
      expect(mocks.push).toHaveBeenCalledWith("/drive/files/f_2"),
    );
  });

  it("says when the image has no text, and refuses an image that is too large", async () => {
    mocks.transcribe.mockRejectedValueOnce(
      new DriveTranscriptError(422, "no_speech"),
    );
    const { unmount } = renderButton();
    await userEvent.click(screen.getByRole("button", { name: "make" }));
    await waitFor(() =>
      expect(mocks.toast.error).toHaveBeenCalledWith("noText:10"),
    );
    unmount();
    renderButton({ sizeBytes: 11 * 1024 * 1024 });
    await userEvent.click(screen.getByRole("button", { name: "make" }));
    expect(mocks.toast.error).toHaveBeenLastCalledWith("tooLarge:10");
    expect(mocks.transcribe).toHaveBeenCalledTimes(1);
    expect(mocks.push).not.toHaveBeenCalled();
  });
});
