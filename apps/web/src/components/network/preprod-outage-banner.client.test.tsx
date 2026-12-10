import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { serializedNetworkCookie } from "@/test-fixtures/network-cookie";

const setNetworkActionMock = vi.fn();
const toastInfoMock = vi.fn();
const toastErrorMock = vi.fn();

vi.mock("@/lib/actions/network/set-network-action", () => ({
  setNetworkAction: (...args: unknown[]) => setNetworkActionMock(...args),
}));

vi.mock("sonner", () => ({
  toast: {
    info: (...args: unknown[]) => toastInfoMock(...args),
    error: (...args: unknown[]) => toastErrorMock(...args),
  },
}));

vi.mock("next-intl", () => ({
  useTranslations: (ns: string) => (key: string) => `${ns}.${key}`,
}));

const WORKSPACE_A = "0198f7a4-2b7e-7c11-8d5a-3f1e9a6b4c01";

describe("PreprodOutageBanner and PreprodStatusGate", () => {
  beforeEach(() => {
    setNetworkActionMock.mockReset();
    toastInfoMock.mockReset();
    toastErrorMock.mockReset();
    document.cookie = `${serializedNetworkCookie(WORKSPACE_A)}; path=/`;
  });

  it("renders outage copy without clearing the cookie until Switch to Mainnet is clicked", async () => {
    setNetworkActionMock.mockResolvedValue(undefined);
    const onRetry = vi.fn();
    const user = userEvent.setup();
    const { PreprodOutageBanner } = await import(
      "./preprod-outage-banner.client"
    );

    render(<PreprodOutageBanner onRetry={onRetry} />);

    expect(screen.getByText("App.Network.Notice.outageTitle")).toBeVisible();
    expect(setNetworkActionMock).not.toHaveBeenCalled();
    expect(document.cookie).toContain("sokosumi_network=");

    await user.click(
      screen.getByRole("button", { name: "App.Network.Notice.retry" }),
    );
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(setNetworkActionMock).not.toHaveBeenCalled();

    await user.click(
      screen.getByRole("button", { name: "App.Network.Strip.switchToMainnet" }),
    );
    await waitFor(() => {
      expect(setNetworkActionMock).toHaveBeenCalledWith({
        network: "mainnet",
        returnTo: expect.any(String),
      });
    });
  });

  it("commits the stale-cookie reset via setNetworkAction and shows the generic notice", async () => {
    setNetworkActionMock.mockResolvedValue(undefined);
    const { PreprodStatusGate } = await import(
      "./preprod-outage-banner.client"
    );

    render(<PreprodStatusGate status="stale" />);

    await waitFor(() => {
      expect(setNetworkActionMock).toHaveBeenCalledWith({
        network: "mainnet",
        returnTo: expect.any(String),
      });
    });
    expect(toastInfoMock).toHaveBeenCalledWith(
      "App.Network.Notice.unavailable",
    );
    expect(
      screen.queryByTestId("preprod-outage-banner"),
    ).not.toBeInTheDocument();
  });

  it("renders PreprodOutageBanner without calling setNetworkAction for unavailable status", async () => {
    const { PreprodStatusGate } = await import(
      "./preprod-outage-banner.client"
    );

    render(<PreprodStatusGate status="unavailable" />);

    expect(screen.getByTestId("preprod-outage-banner")).toBeVisible();
    expect(setNetworkActionMock).not.toHaveBeenCalled();
    expect(toastInfoMock).not.toHaveBeenCalled();
    expect(document.cookie).toContain("sokosumi_network=");
  });
});
