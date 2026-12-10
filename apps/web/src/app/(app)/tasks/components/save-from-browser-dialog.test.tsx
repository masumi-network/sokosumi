import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { toast } from "sonner";
import { describe, expect, it, vi } from "vitest";

import { saveToSokosumiBookmarklet } from "@/app/tasks/utils/save-to-sokosumi-bookmarklet";
import messages from "@/messages/en.json";
import { SaveFromBrowserDialog } from "./save-from-browser-dialog";

vi.mock("sonner", () => ({
  toast: { info: vi.fn(), success: vi.fn(), error: vi.fn() },
}));

function renderDialog() {
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <SaveFromBrowserDialog open onOpenChange={vi.fn()} />
    </NextIntlClientProvider>,
  );
}

describe("SaveFromBrowserDialog", () => {
  it("offers a draggable bookmark that opens New task on this Sokosumi", () => {
    renderDialog();

    const bookmark = screen.getByText("Save to Sokosumi").closest("a");
    expect(bookmark).toHaveAttribute("draggable", "true");
    expect(bookmark).toHaveAttribute(
      "href",
      saveToSokosumiBookmarklet(window.location.origin),
    );
  });

  it("explains dragging instead of running the bookmark here", async () => {
    renderDialog();

    await userEvent.click(screen.getByText("Save to Sokosumi"));

    expect(toast.info).toHaveBeenCalledWith(
      "Drag the button to your bookmarks bar instead of clicking it.",
    );
  });

  it("copies the bookmark code for browsers without a bar", async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText");
    renderDialog();

    await user.click(
      screen.getByRole("button", { name: "Copy bookmark code" }),
    );

    expect(writeText).toHaveBeenCalledWith(
      saveToSokosumiBookmarklet(window.location.origin),
    );
    expect(toast.success).toHaveBeenCalledWith("Bookmark code copied");
  });
});

describe("SaveFromBrowserDialog when copying fails", () => {
  it("shows the code to select by hand", async () => {
    const user = userEvent.setup();
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(
      new Error("denied"),
    );
    renderDialog();

    await user.click(
      screen.getByRole("button", { name: "Copy bookmark code" }),
    );

    expect(toast.error).toHaveBeenCalledWith(
      "Failed to copy bookmark code. Select the code below and copy it.",
    );
    expect(screen.getByRole("textbox", { name: "Bookmark code" })).toHaveValue(
      saveToSokosumiBookmarklet(window.location.origin),
    );
  });
});
