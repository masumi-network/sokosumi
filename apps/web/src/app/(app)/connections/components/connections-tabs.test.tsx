import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { describe, expect, it, vi } from "vitest";

import { ConnectionsTabs } from "./connections-tabs";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

vi.mock("./authorized-clients", () => ({
  OAuthAuthorizedClients: ({
    onSetUpMcp,
    onFocusFallback,
  }: {
    onSetUpMcp: () => void;
    onFocusFallback: () => void;
  }) => (
    <div>
      Connected apps panel
      <button type="button" onClick={onSetUpMcp}>
        setUpMcp
      </button>
      <button type="button" onClick={onFocusFallback}>
        focusFallback
      </button>
    </div>
  ),
}));

function renderTabs(searchParams: string) {
  const onUrlUpdate = vi.fn();
  render(
    <NuqsTestingAdapter
      searchParams={searchParams}
      onUrlUpdate={onUrlUpdate}
      hasMemory
    >
      <ConnectionsTabs mcpContent={<div>MCP panel</div>} />
    </NuqsTestingAdapter>,
  );
  return onUrlUpdate;
}

describe("ConnectionsTabs", () => {
  it("falls back to connected-apps and cleans up an invalid tab query parameter", async () => {
    const onUrlUpdate = renderTabs("?tab=invalid-tab");

    expect(
      screen.getByRole("tab", { name: "tabs.connectedApps" }),
    ).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("Connected apps panel")).toBeVisible();

    await waitFor(() => expect(onUrlUpdate).toHaveBeenCalled());
    expect(onUrlUpdate.mock.lastCall?.[0].searchParams.get("tab")).toBeNull();
  });

  it("opens the requested valid tab and updates the URL when switching", async () => {
    const user = userEvent.setup();
    const onUrlUpdate = renderTabs("?tab=mcp");

    expect(screen.getByRole("tab", { name: "tabs.mcp" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByText("MCP panel")).toBeVisible();

    await user.click(screen.getByRole("tab", { name: "tabs.connectedApps" }));

    expect(screen.getByText("Connected apps panel")).toBeVisible();
    expect(onUrlUpdate).toHaveBeenCalled();
  });

  it("opens MCP in place from the empty apps list and focuses its tab", async () => {
    const user = userEvent.setup();
    const onUrlUpdate = renderTabs("");

    await user.click(screen.getByRole("button", { name: "setUpMcp" }));

    const mcpTab = screen.getByRole("tab", { name: "tabs.mcp" });
    expect(mcpTab).toHaveAttribute("aria-selected", "true");
    expect(mcpTab).toHaveFocus();
    expect(screen.getByText("MCP panel")).toBeVisible();
    await waitFor(() =>
      expect(onUrlUpdate.mock.lastCall?.[0].searchParams.get("tab")).toBe(
        "mcp",
      ),
    );
  });

  it("uses the Connected apps tab as the panel's focus fallback", async () => {
    const user = userEvent.setup();
    renderTabs("");

    await user.click(screen.getByRole("button", { name: "focusFallback" }));

    expect(
      screen.getByRole("tab", { name: "tabs.connectedApps" }),
    ).toHaveFocus();
  });
});
