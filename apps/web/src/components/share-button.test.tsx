import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ShareButton } from "@/components/share-button";
import { CoreNetworkProvider } from "@/contexts/core-network-context";
import { MAINNET, PREPROD } from "@/lib/network/network-choice";

const toastSuccessMock = vi.fn();
const toastErrorMock = vi.fn();

vi.mock("next-intl", () => ({
  useTranslations: (ns: string) => (key: string) => `${ns}.${key}`,
}));

vi.mock("sonner", () => ({
  toast: {
    success: (...args: unknown[]) => toastSuccessMock(...args),
    error: (...args: unknown[]) => toastErrorMock(...args),
  },
}));

describe("ShareButton", () => {
  beforeEach(() => {
    toastSuccessMock.mockReset();
    toastErrorMock.mockReset();
  });

  it("copies a byte-equal URL with no network param on Mainnet", async () => {
    const user = userEvent.setup();
    const writeText = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockResolvedValue(undefined);
    render(
      <CoreNetworkProvider network={MAINNET}>
        <ShareButton
          url={new URL("https://app.sokosumi.test/agents/agent-1")}
        />
      </CoreNetworkProvider>,
    );

    await user.click(
      screen.getByRole("button", { name: "Components.ShareButton.share" }),
    );

    expect(writeText).toHaveBeenCalledWith(
      "https://app.sokosumi.test/agents/agent-1",
    );
    expect(toastSuccessMock).toHaveBeenCalledWith(
      "Components.ShareButton.linkCopied",
    );
  });

  it("appends ?network=preprod on Preprod", async () => {
    const user = userEvent.setup();
    const writeText = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockResolvedValue(undefined);
    render(
      <CoreNetworkProvider network={PREPROD}>
        <ShareButton
          url={new URL("https://app.sokosumi.test/agents/agent-1")}
        />
      </CoreNetworkProvider>,
    );

    await user.click(
      screen.getByRole("button", { name: "Components.ShareButton.share" }),
    );

    expect(writeText).toHaveBeenCalledWith(
      "https://app.sokosumi.test/agents/agent-1?network=preprod",
    );
  });
});
