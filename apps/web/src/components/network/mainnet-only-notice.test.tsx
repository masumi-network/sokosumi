import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MainnetOnlyNotice } from "./mainnet-only-notice";

const setNetworkActionMock = vi.fn();

vi.mock("next-intl", () => ({
  useTranslations: (ns: string) => (key: string) => `${ns}.${key}`,
}));

vi.mock("@/lib/actions/network/set-network-action", () => ({
  setNetworkAction: (input: unknown) => setNetworkActionMock(input),
}));

describe("MainnetOnlyNotice", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setNetworkActionMock.mockResolvedValue({ ok: true, value: undefined });
  });

  it("renders the default notice and switches to Mainnet on click", async () => {
    const user = userEvent.setup();
    render(<MainnetOnlyNotice />);

    const notice = screen.getByTestId("mainnet-only-notice");
    expect(notice).toHaveAttribute("role", "note");
    expect(notice).toHaveTextContent("App.Network.MainnetOnly.title");
    expect(notice).toHaveTextContent("App.Network.MainnetOnly.description");

    await user.click(
      screen.getByRole("button", {
        name: "App.Network.MainnetOnly.switchButton",
      }),
    );

    expect(setNetworkActionMock).toHaveBeenCalledWith({
      network: "mainnet",
      returnTo: "/",
    });
  });

  it("renders the billing variant and passes returnTo when clicked", async () => {
    const user = userEvent.setup();
    render(<MainnetOnlyNotice variant="billing" returnTo="/billing" />);

    expect(screen.getByTestId("mainnet-only-notice")).toHaveTextContent(
      "App.Network.MainnetOnly.billingNotice",
    );

    await user.click(
      screen.getByRole("button", {
        name: "App.Network.MainnetOnly.openMainnetBilling",
      }),
    );

    expect(setNetworkActionMock).toHaveBeenCalledWith({
      network: "mainnet",
      returnTo: "/billing",
    });
  });
});
