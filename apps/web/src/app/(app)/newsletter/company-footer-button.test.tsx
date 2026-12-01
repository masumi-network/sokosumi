import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/messages/en.json";

const mocks = vi.hoisted(() => ({
  session: {
    data: { session: { activeOrganizationId: "org-1" as string | null } },
  },
  profile: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("@/lib/auth/auth.client", () => ({ useSession: () => mocks.session }));
vi.mock("@/lib/services/company.client", () => ({
  companyService: { profile: mocks.profile },
}));
vi.mock("sonner", () => ({ toast: mocks.toast }));

import { CompanyFooterButton } from "./company-footer-button";

function renderButton(value = "") {
  const onChange = vi.fn();
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <CompanyFooterButton value={value} onChange={onChange} disabled={false} />
    </NextIntlClientProvider>,
  );
  return onChange;
}

const button = () =>
  screen.getByRole("button", { name: "Use company details" });

describe("CompanyFooterButton", () => {
  beforeEach(() => {
    mocks.session.data.session.activeOrganizationId = "org-1";
    mocks.profile.mockReset();
    mocks.toast.success.mockReset();
    mocks.toast.error.mockReset();
  });

  it("fills the footer from the company profile and offers undo over old text", async () => {
    mocks.profile.mockResolvedValue({
      source: "profile",
      profile: {
        legal: {
          legalName: "utxo AG",
          businessAddress: "Bahnhofstrasse 1, 6300 Zug",
          vatId: "CHE-1 MWST",
        },
      },
    });
    const onChange = renderButton("Old footer");
    await userEvent.click(button());

    expect(onChange).toHaveBeenCalledWith(
      "utxo AG\nBahnhofstrasse 1, 6300 Zug\nVAT ID: CHE-1 MWST",
    );
    const [message, options] = mocks.toast.success.mock.calls[0] ?? [];
    expect(message).toBe("Footer filled from your company profile");
    options.action.onClick();
    expect(onChange).toHaveBeenLastCalledWith("Old footer");
  });

  it("links to the Company Profile when there is none yet", async () => {
    mocks.profile.mockResolvedValue({ source: "none", profile: null });
    const onChange = renderButton();
    await userEvent.click(button());

    expect(onChange).not.toHaveBeenCalled();
    expect(
      screen.getByRole("link", { name: "Add them in Company" }),
    ).toHaveAttribute("href", "/company/profile");
  });

  it("says so when the profile cannot load", async () => {
    mocks.profile.mockRejectedValue(new Error("boom"));
    renderButton();
    await userEvent.click(button());

    expect(mocks.toast.error).toHaveBeenCalledWith(
      "Couldn't load your company details. Try again.",
    );
  });

  it("is hidden in a personal workspace", () => {
    mocks.session.data.session.activeOrganizationId = null;
    renderButton();

    expect(screen.queryByRole("button")).toBeNull();
  });
});
