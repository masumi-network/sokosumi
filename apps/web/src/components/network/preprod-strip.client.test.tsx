import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { HeaderChrome } from "@/app/components/header/header-chrome.client";
import { CommonErrorCode } from "@/lib/actions/errors/error-codes/common";
import enMessages from "../../../messages/en.json";
import { PreprodStrip, runNetworkSwitch } from "./preprod-strip.client";

vi.mock("@/app/components/app-shell-safe-area", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/app/components/app-shell-safe-area")
  >()),
  APP_PREPROD_STRIP_STYLE: { "--app-strip-height": "3rem" },
}));

const setNetworkActionMock = vi.fn();

vi.mock("@/lib/actions/network/set-network-action", () => ({
  setNetworkAction: (...args: unknown[]) => setNetworkActionMock(...args),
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

  it("renders single-line inverted-neutral copy and calls setNetworkAction with mainnet", async () => {
    setNetworkActionMock.mockResolvedValue(undefined);

    renderWithMessages(<PreprodStrip />);

    const strip = screen.getByTestId("preprod-strip");
    expect(strip).toHaveClass(
      "bg-foreground",
      "text-background",
      "h-[var(--app-strip-height)]",
    );
    expect(strip.style.getPropertyValue("--app-strip-height")).toBe("3rem");
    expect(strip.className).not.toContain("warning");
    const copy = strip.querySelector("p");
    expect(copy).toHaveClass("truncate");
    expect(copy).toHaveAttribute(
      "title",
      "Preprod: test data, nothing is charged, may be reset",
    );
    expect(strip).toHaveTextContent(
      "Preprod: test data, nothing is charged, may be reset",
    );

    await userEvent.click(
      screen.getByRole("button", { name: "Switch to Mainnet" }),
    );

    await waitFor(() => {
      expect(setNetworkActionMock).toHaveBeenCalledWith({
        network: "mainnet",
        returnTo: "/agents?q=test",
      });
    });
  });

  it("shows an error toast when switching back to Mainnet fails", async () => {
    setNetworkActionMock.mockResolvedValue({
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

  it("propagates Next redirect control flow without showing an error toast", async () => {
    const redirectError = Object.assign(new Error("NEXT_REDIRECT"), {
      digest: "NEXT_REDIRECT;replace;/agents;307;",
    });
    setNetworkActionMock.mockRejectedValueOnce(redirectError);

    await expect(
      runNetworkSwitch("mainnet", "Could not switch network. Try again."),
    ).rejects.toBe(redirectError);
    expect(toast.error).not.toHaveBeenCalled();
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
    expect(setNetworkActionMock).not.toHaveBeenCalled();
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
