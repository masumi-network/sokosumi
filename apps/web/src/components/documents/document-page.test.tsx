import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it, vi } from "vitest";
import messages from "../../../messages/en.json";
import { DocumentPage } from "./document-page";

const m = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  copyFormatted: vi.fn(),
}));
vi.mock("sonner", () => ({
  toast: { success: m.success, error: m.error },
}));
vi.mock("@/lib/utils/copy-formatted.client", () => ({
  copyFormatted: m.copyFormatted,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));
// The editor is a client-only chunk; the read view is enough here.
vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("@/app/drive/components/drive-share-dialog", () => ({
  DriveShareDialog: () => null,
}));

const TEXT = "# Plan\n\nShip it.\n";

afterEach(() => {
  vi.clearAllMocks();
});

async function copyWithFormatting(initialText = TEXT) {
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <DocumentPage
        id="doc-1"
        organizationId={null}
        name="Plan.md"
        pathname="Plan.md"
        initialText={initialText}
        initialEtag="1"
        readOnly
      />
    </NextIntlClientProvider>,
  );
  await userEvent.click(screen.getByRole("button", { name: "More" }));
  await userEvent.click(
    await screen.findByRole("menuitem", { name: "Copy with formatting" }),
  );
}

it("copies the Document with its formatting from the More menu", async () => {
  m.copyFormatted.mockResolvedValue(true);

  await copyWithFormatting();

  expect(m.copyFormatted).toHaveBeenCalledWith(TEXT);
  expect(m.success).toHaveBeenCalledWith("Copied with formatting");
});

it("leaves the Document's front matter out of the copy", async () => {
  m.copyFormatted.mockResolvedValue(true);

  await copyWithFormatting(`---\nowner: Mara\n---\n\n${TEXT}`);

  expect(m.copyFormatted).toHaveBeenCalledWith(TEXT);
});

it("says Copied where the browser can copy plain text only", async () => {
  m.copyFormatted.mockResolvedValue(false);

  await copyWithFormatting();

  expect(m.success).toHaveBeenCalledWith("Copied");
});

it("says so when the copy fails", async () => {
  m.copyFormatted.mockRejectedValue(new Error("denied"));

  await copyWithFormatting();

  expect(m.error).toHaveBeenCalledWith("Unable to copy. Try again.");
});
