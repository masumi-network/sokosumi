import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/messages/en.json";

const mocks = vi.hoisted(() => ({
  session: {
    data: { session: { activeOrganizationId: "org-1" as string | null } },
  },
  profile: vi.fn(),
  toast: { success: vi.fn() },
}));

vi.mock("@/lib/auth/auth.client", () => ({ useSession: () => mocks.session }));
vi.mock("@/lib/services/company.client", () => ({
  companyService: { profile: mocks.profile },
}));
vi.mock("sonner", () => ({ toast: mocks.toast }));

import { CompanyFooterButton } from "./company-footer-button";

const LEGAL = {
  legalName: "utxo AG",
  businessAddress: "Bahnhofstrasse 1, 6300 Zug",
  vatId: "CHE-1 MWST",
};

let queryClient: QueryClient;

function renderButton(value = "") {
  const onChange = vi.fn();
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <NextIntlClientProvider locale="en" messages={en}>
        <CompanyFooterButton
          value={value}
          onChange={onChange}
          disabled={false}
        />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
  return onChange;
}

describe("CompanyFooterButton", () => {
  beforeEach(() => {
    mocks.session.data.session.activeOrganizationId = "org-1";
    mocks.profile.mockReset();
    mocks.toast.success.mockReset();
  });

  it("fills the footer from the saved profile and offers undo over old text", async () => {
    mocks.profile.mockResolvedValue({
      source: "profile",
      profile: { legal: LEGAL },
      manage: true,
    });
    const onChange = renderButton("Old footer");
    await userEvent.click(
      await screen.findByRole("button", { name: "Use company details" }),
    );

    expect(onChange).toHaveBeenCalledWith(
      "utxo AG\nBahnhofstrasse 1, 6300 Zug\nVAT ID: CHE-1 MWST",
    );
    const [message, options] = mocks.toast.success.mock.calls[0] ?? [];
    expect(message).toBe("Footer filled from your company profile");
    options.action.onClick();
    expect(onChange).toHaveBeenLastCalledWith("Old footer");
  });

  it("links to Company when no saved profile has an address", async () => {
    mocks.profile.mockResolvedValue({
      source: "profile",
      profile: { legal: { legalName: "utxo AG" } },
      manage: true,
    });
    renderButton();

    expect(
      await screen.findByRole("link", { name: "Company" }),
    ).toHaveAttribute("href", "/company/profile");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("offers the fill once the profile is saved in Company", async () => {
    mocks.profile.mockResolvedValueOnce({
      source: "none",
      profile: null,
      manage: true,
    });
    renderButton();
    await screen.findByRole("link", { name: "Company" });

    mocks.profile.mockResolvedValue({
      source: "profile",
      profile: { legal: LEGAL },
      manage: true,
    });
    // What a save in Company does: reload everything under its key.
    await act(() =>
      queryClient.invalidateQueries({ queryKey: ["org-1", "company"] }),
    );

    expect(
      await screen.findByRole("button", { name: "Use company details" }),
    ).toBeVisible();
  });

  it("does not fill from a data room draft the owner never saved", async () => {
    mocks.profile.mockResolvedValue({
      source: "room",
      profile: { legal: LEGAL },
      manage: true,
    });
    renderButton();

    await screen.findByRole("link", { name: "Company" });
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows nothing to a member, who cannot read the profile", async () => {
    mocks.profile.mockResolvedValue({
      source: "none",
      profile: null,
      manage: false,
    });
    renderButton();

    await vi.waitFor(() => expect(mocks.profile).toHaveBeenCalled());
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("shows nothing in a personal workspace", () => {
    mocks.session.data.session.activeOrganizationId = null;
    renderButton();

    expect(mocks.profile).not.toHaveBeenCalled();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
