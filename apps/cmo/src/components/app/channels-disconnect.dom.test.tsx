// @vitest-environment happy-dom

import type { CmoOverview } from "@sokosumi/core-client";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cmoOverview } from "../../test-fixtures/cmo";
import { ChannelsPage, type DisconnectChannel } from "./pages";

let root: Root | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(async () => {
  if (root) {
    await act(() => root?.unmount());
    root = null;
  }
  host.remove();
  vi.unstubAllGlobals();
});

const LINKEDIN_ACTIVE = {
  id: "conn-linkedin",
  provider: "linkedin",
  handle: "acme",
  displayName: "Acme",
  status: "ACTIVE",
  personalProfile: false,
};

const X_ACTIVE = {
  id: "conn-x",
  provider: "x",
  handle: "@acme",
  displayName: "Acme",
  status: "ACTIVE",
  personalProfile: false,
};

function ChannelsHarness({
  initialOverview,
  disconnect,
}: {
  initialOverview: CmoOverview;
  disconnect: DisconnectChannel;
}) {
  const [overview, setOverview] = useState(initialOverview);
  return (
    <ChannelsPage
      overview={overview}
      compose={() => {}}
      connect={async () => ({ url: null, error: null })}
      change={async () => ({ url: null, error: null })}
      disconnect={disconnect}
      connectAds={async () => ({ url: null, error: null })}
      addMailingList={async () => ({ overview: null, error: null })}
      openSeo={() => {}}
      connectMeasurement={async () => ({ url: null, error: null })}
      onChange={setOverview}
    />
  );
}

function buttonByLabel(label: string): HTMLButtonElement | null {
  return host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
}

function buttonByText(text: string): HTMLButtonElement | null {
  return (
    Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent?.trim() === text,
    ) ?? null
  );
}

function rowFor(networkName: string): HTMLLIElement | null {
  return (
    Array.from(host.querySelectorAll<HTMLLIElement>("li.crow")).find(
      (item) => item.querySelector("b")?.textContent?.trim() === networkName,
    ) ?? null
  );
}

describe("ChannelsPage social account disconnect", () => {
  it("requires inline confirmation and lets Cancel or Escape back out with focus restored", async () => {
    const disconnect = vi.fn<DisconnectChannel>();
    root = createRoot(host);
    await act(async () => {
      root?.render(
        <ChannelsHarness
          initialOverview={cmoOverview({
            channels: [LINKEDIN_ACTIVE, X_ACTIVE],
          })}
          disconnect={disconnect}
        />,
      );
    });

    const disconnectX = buttonByLabel("Disconnect X");
    expect(disconnectX).not.toBeNull();
    expect(disconnectX?.getAttribute("aria-expanded")).toBe("false");

    await act(async () => {
      disconnectX?.click();
    });

    expect(disconnect).not.toHaveBeenCalled();
    expect(disconnectX?.getAttribute("aria-expanded")).toBe("true");
    const region = host.querySelector(
      '[role="region"][aria-label="Disconnect X"]',
    );
    expect(region?.textContent).toContain("Disconnect X (@acme)?");

    const cancel = buttonByText("Cancel");
    expect(cancel).not.toBeNull();
    await act(async () => {
      cancel?.click();
    });

    expect(disconnect).not.toHaveBeenCalled();
    expect(host.querySelector('[role="region"]')).toBeNull();
    expect(document.activeElement).toBe(disconnectX);

    // Re-open on X, switch to LinkedIn, then dismiss with Escape.
    await act(async () => {
      disconnectX?.click();
    });
    const disconnectLinkedIn = buttonByLabel("Disconnect LinkedIn");
    await act(async () => {
      disconnectLinkedIn?.click();
    });
    expect(
      host.querySelector('[role="region"][aria-label="Disconnect X"]'),
    ).toBeNull();
    const linkedInRegion = host.querySelector<HTMLElement>(
      '[role="region"][aria-label="Disconnect LinkedIn"]',
    );
    expect(linkedInRegion?.textContent).toContain(
      "Disconnect LinkedIn (acme)?",
    );

    // Pressing Escape while focus is still on the Disconnect button closes the confirmation.
    await act(async () => {
      disconnectLinkedIn?.focus();
      disconnectLinkedIn?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });

    expect(host.querySelector('[role="region"]')).toBeNull();
    expect(document.activeElement).toBe(disconnectLinkedIn);

    // Re-open LinkedIn and dismiss via Escape from inside the confirmation region.
    await act(async () => {
      disconnectLinkedIn?.click();
    });
    const reopenedRegion = host.querySelector<HTMLElement>(
      '[role="region"][aria-label="Disconnect LinkedIn"]',
    );
    await act(async () => {
      reopenedRegion?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });

    expect(host.querySelector('[role="region"]')).toBeNull();
    expect(document.activeElement).toBe(disconnectLinkedIn);
    expect(disconnect).not.toHaveBeenCalled();
  });

  it("shows pending state, blocks duplicate clicks, updates to Not connected, and announces status", async () => {
    let resolveDisconnect!: (value: {
      overview: CmoOverview | null;
      error: string | null;
    }) => void;
    const disconnect = vi.fn<DisconnectChannel>(
      () =>
        new Promise((resolve) => {
          resolveDisconnect = resolve;
        }),
    );

    const initialOverview = cmoOverview({
      channels: [LINKEDIN_ACTIVE, X_ACTIVE],
    });
    root = createRoot(host);
    await act(async () => {
      root?.render(
        <ChannelsHarness
          initialOverview={initialOverview}
          disconnect={disconnect}
        />,
      );
    });

    await act(async () => {
      buttonByLabel("Disconnect X")?.click();
    });

    const confirm = buttonByText("Yes, disconnect");
    expect(confirm).not.toBeNull();

    await act(async () => {
      confirm?.click();
      confirm?.click();
    });

    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(disconnect).toHaveBeenCalledWith("conn-x");
    expect(buttonByText("Disconnecting…")?.disabled).toBe(true);
    expect(buttonByText("Cancel")?.disabled).toBe(true);
    expect(buttonByLabel("Disconnect LinkedIn")?.disabled).toBe(true);

    // Core keeps the latest row with status DISCONNECTED; the UI must show Not connected + Connect.
    const afterOverview = cmoOverview({
      channels: [LINKEDIN_ACTIVE, { ...X_ACTIVE, status: "DISCONNECTED" }],
    });

    await act(async () => {
      resolveDisconnect({ overview: afterOverview, error: null });
    });

    expect(host.querySelector('[role="region"]')).toBeNull();
    expect(host.querySelector('[role="status"]')?.textContent).toBe(
      "Disconnected X.",
    );

    const xRow = rowFor("X");
    expect(xRow?.textContent).toContain("Not connected");
    expect(xRow?.textContent).not.toContain("@acme");
    expect(xRow?.textContent).not.toContain("Reconnect");
    const xConnectButton = xRow?.querySelector<HTMLButtonElement>("button");
    expect(xConnectButton?.textContent?.trim()).toBe("Connect");
    expect(document.activeElement).toBe(xConnectButton);

    // LinkedIn remains connected and interactive.
    const linkedInRow = rowFor("LinkedIn");
    expect(linkedInRow?.textContent).toContain("Connected");
    expect(buttonByLabel("Disconnect LinkedIn")?.disabled).toBe(false);
  });

  it("keeps confirmation open with an inline alert when disconnect returns an error or throws", async () => {
    const disconnect = vi
      .fn<DisconnectChannel>()
      .mockResolvedValueOnce({
        overview: null,
        error: "Could not reach X right now.",
      })
      .mockRejectedValueOnce(new Error("Network offline"));

    root = createRoot(host);
    await act(async () => {
      root?.render(
        <ChannelsHarness
          initialOverview={cmoOverview({ channels: [X_ACTIVE] })}
          disconnect={disconnect}
        />,
      );
    });

    await act(async () => {
      buttonByLabel("Disconnect X")?.click();
    });
    await act(async () => {
      buttonByText("Yes, disconnect")?.click();
    });

    const region = host.querySelector(
      '[role="region"][aria-label="Disconnect X"]',
    );
    expect(region).not.toBeNull();
    expect(region?.querySelector('[role="alert"]')?.textContent).toBe(
      "Could not reach X right now.",
    );
    expect(buttonByText("Yes, disconnect")?.disabled).toBe(false);

    // Retry and fail with an unexpected rejection.
    await act(async () => {
      buttonByText("Yes, disconnect")?.click();
    });

    expect(region?.querySelector('[role="alert"]')?.textContent).toBe(
      "Could not disconnect the account. Try again.",
    );
    expect(disconnect).toHaveBeenCalledTimes(2);
  });

  it("keeps Reconnect for accounts that need reauthorization while treating DISCONNECTED as Connect", async () => {
    root = createRoot(host);
    await act(async () => {
      root?.render(
        <ChannelsHarness
          initialOverview={cmoOverview({
            channels: [
              {
                ...X_ACTIVE,
                status: "REAUTHORIZATION_REQUIRED",
              },
              {
                ...LINKEDIN_ACTIVE,
                status: "DISCONNECTED",
              },
            ],
          })}
          disconnect={async () => ({ overview: null, error: null })}
        />,
      );
    });

    const xRow = rowFor("X");
    expect(xRow?.textContent).toContain("@acme");
    expect(xRow?.querySelector("button")?.textContent?.trim()).toBe(
      "Reconnect",
    );
    expect(buttonByLabel("Disconnect X")).toBeNull();

    const linkedInRow = rowFor("LinkedIn");
    expect(linkedInRow?.textContent).toContain("Not connected");
    expect(linkedInRow?.textContent).not.toContain("acme");
    expect(linkedInRow?.querySelector("button")?.textContent?.trim()).toBe(
      "Connect",
    );
  });
});
