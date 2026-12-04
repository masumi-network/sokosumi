import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";

import messages from "@/../messages/en.json";

const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: toastMock,
}));

import { CliInstallTabs } from "./cli-install-tabs.client";

function renderWithIntl(ui: React.ReactElement) {
  return render(
    <NextIntlClientProvider locale="en" messages={messages}>
      {ui}
    </NextIntlClientProvider>,
  );
}

describe("CliInstallTabs", () => {
  const writeText = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    writeText.mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
  });

  it("defaults to the shell installer and switches to npm", () => {
    renderWithIntl(<CliInstallTabs />);

    expect(
      screen.getByText(
        "curl -fsSL https://www.sokosumi.com/cli/install.sh | sh",
      ),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("radio", { name: "npm" }));

    expect(
      screen.getByText("npm i -g @masumi_network/sokosumi"),
    ).toBeInTheDocument();
  });

  it("copies the active install command to the clipboard", async () => {
    renderWithIntl(<CliInstallTabs />);

    fireEvent.click(screen.getByRole("button", { name: "Copy Shell command" }));

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(
        "curl -fsSL https://www.sokosumi.com/cli/install.sh | sh",
      );
    });
    expect(toastMock.success).toHaveBeenCalledWith(
      "Command copied to clipboard",
    );
  });
});
