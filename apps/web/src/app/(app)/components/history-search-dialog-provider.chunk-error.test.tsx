import { expectConsole } from "@sokosumi/utils/test-console";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// The dialog's chunk fails to load (an offline drop, a stale deploy): its
// component throws where the loaded one would render.
vi.mock("next/dynamic", () => ({
  default: () => () => {
    throw new Error("chunk load failed");
  },
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

vi.mock("@/hooks/use-is-apple-platform", () => ({
  default: () => false,
}));

import { HistorySearchDialogProvider } from "@/app/components/history-search-dialog-provider";

describe("HistorySearchDialogProvider when its chunk fails", () => {
  it("shows the failure in a dialog the reader can close and open again", async () => {
    // The failed load, reported once.
    expectConsole("error", /^Error: chunk load failed/);
    expectConsole("error", /^\[history-search-dialog-error-boundary\]/);
    render(
      <HistorySearchDialogProvider
        activeOrganizationId={null}
        currentUserId="user-me"
      >
        <main>page</main>
      </HistorySearchDialogProvider>,
    );

    await act(async () => {
      fireEvent.keyDown(window, { key: "k", metaKey: true });
    });
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("tryAgain");

    await act(async () => {
      fireEvent.keyDown(dialog, { key: "Escape" });
    });
    expect(screen.queryByRole("dialog")).toBeNull();

    await act(async () => {
      fireEvent.keyDown(window, { key: "k", metaKey: true });
    });
    expect(await screen.findByRole("dialog")).toHaveTextContent("tryAgain");
  });
});
