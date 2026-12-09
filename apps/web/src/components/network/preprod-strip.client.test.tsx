import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { HeaderChrome } from "@/app/components/header/header-chrome.client";
import { CommonErrorCode } from "@/lib/actions/errors/error-codes/common";
import { setNetworkAction } from "@/lib/actions/network/set-network-action";
import enMessages from "../../../messages/en.json";
import { PreprodStrip } from "./preprod-strip.client";

vi.mock("@/lib/actions/network/set-network-action", () => ({
  setNetworkAction: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: {
    error: vi.fn(),
  },
}));

function renderWithMessages(ui: React.ReactNode) {
  return render(
    <NextIntlClientProvider locale="en" messages={enMessages}>
      {ui}
    </NextIntlClientProvider>,
  );
}

describe("PreprodStrip", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.history.replaceState({}, "", "/agents?q=test");
  });

  it("renders inverted-neutral copy and calls setNetworkAction with mainnet", async () => {
    vi.mocked(setNetworkAction).mockResolvedValue(
      undefined as unknown as Awaited<ReturnType<typeof setNetworkAction>>,
    );

    renderWithMessages(<PreprodStrip />);

    const strip = screen.getByTestId("preprod-strip");
    expect(strip).toHaveClass("bg-foreground", "text-background");
    expect(strip.className).not.toContain("warning");
    expect(strip).toHaveTextContent(
      "Preprod: test data, nothing is charged, may be reset",
    );

    await userEvent.click(
      screen.getByRole("button", { name: "Switch to Mainnet" }),
    );

    await waitFor(() => {
      expect(setNetworkAction).toHaveBeenCalledWith({
        network: "mainnet",
        returnTo: "/agents?q=test",
      });
    });
  });

  it("shows an error toast when switching back to Mainnet fails", async () => {
    vi.mocked(setNetworkAction).mockResolvedValue({
      ok: false,
      error: { code: CommonErrorCode.UNAUTHORIZED },
    });

    renderWithMessages(<PreprodStrip />);

    await userEvent.click(
      screen.getByRole("button", { name: "Switch to Mainnet" }),
    );

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        "Could not switch network. Try again.",
      );
    });
  });
});

describe("HeaderChrome Preprod strip placement", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders no strip element and does not call setNetworkAction on Mainnet", () => {
    renderWithMessages(
      <HeaderChrome className="px-4 py-3">
        <span>header-controls</span>
      </HeaderChrome>,
    );

    expect(screen.queryByTestId("preprod-strip")).not.toBeInTheDocument();
    expect(setNetworkAction).not.toHaveBeenCalled();
  });

  it("renders the strip inside the fixed banner below the safe-area underlay and above the header row on Preprod", () => {
    renderWithMessages(
      <HeaderChrome className="px-4 py-3" isPreprod>
        <span>header-controls</span>
      </HeaderChrome>,
    );

    const header = screen.getByRole("banner");
    const underlay = header.querySelector(
      "[data-testid='header-safe-area-underlay']",
    );
    const strip = screen.getByTestId("preprod-strip");
    const headerRow = header.querySelector(".h-16");

    expect(underlay).toBeTruthy();
    expect(headerRow).toBeTruthy();
    expect(header).toContainElement(strip);
    expect(
      (underlay as Element).compareDocumentPosition(strip) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      strip.compareDocumentPosition(headerRow as Element) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});
