import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

vi.mock("@/app/components/project-scope/use-project-scope", () => ({
  useProjectScope: () => ({ hrefFor: (href: string) => href }),
}));

const openConsentPreferencesMock = vi.fn();

vi.mock("@/components/analytics/cookie-banner", () => ({
  openConsentPreferences: (...args: unknown[]) =>
    openConsentPreferencesMock(...args),
}));

import { resolveMobileAppBackTarget } from "@/app/components/mobile-app-chrome";
import { NAV_DESTINATIONS } from "@/app/components/sidebar/components/sidebar-sections";
import {
  YouCompanyStackClient,
  YouDeveloperStackClient,
  YouHelpStackClient,
  YouLegalStackClient,
} from "@/app/you/components/you-submenu-stack.client";

describe("You submenu stacked screens", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("Company", () => {
    // Written out: read from NAV_DESTINATIONS, a wrong address would pass.
    const all = [
      ["companyOverview", "/company"],
      ["companyTeam", "/company/team"],
      ["companyProfile", "/company/profile"],
      ["companyHolidays", "/company/holidays"],
      ["companyDataRooms", "/company/data-rooms"],
      ["companyFundraising", "/company/fundraising"],
    ];
    const rows = () =>
      screen
        .getAllByRole("link")
        .map((link) => [link.textContent, link.getAttribute("href")]);

    it("lists every Company page for an owner or admin", () => {
      render(<YouCompanyStackClient companyManage />);

      expect(rows()).toEqual(all);
      expect(
        NAV_DESTINATIONS.filter(({ group }) => group === "company"),
      ).toHaveLength(all.length);
      // The page's title, with no group heading under it.
      expect(
        screen.getAllByRole("heading").map((heading) => heading.textContent),
      ).toEqual(["groups.company"]);
    });

    it("leaves out what only an owner or admin may open", () => {
      render(<YouCompanyStackClient companyManage={false} />);

      expect(rows()).toEqual(
        all.filter(
          ([label]) =>
            label !== "companyProfile" && label !== "companyFundraising",
        ),
      );
    });

    it("opens only pages whose Back is this list", () => {
      render(<YouCompanyStackClient companyManage />);

      const backs = rows().map(
        ([, href]) => resolveMobileAppBackTarget(href)?.href,
      );
      expect(new Set(backs)).toEqual(new Set(["/you/company"]));
    });
  });

  it("lists developer destinations in the stacked menu surface", () => {
    render(<YouDeveloperStackClient showDeveloperVendors={false} />);

    const screenRoot = screen.getByTestId("mobile-stacked-menu-screen");
    expect(screenRoot).toBeInTheDocument();
    // Fills the width and starts where /you does: main's p-4 is the only top gap.
    expect(screenRoot.className).not.toMatch(/\bmax-w-|\bmx-auto\b|\bp[txy]?-/);
    expect(screenRoot.className).toContain("pb-6");
    expect(
      screen.getByRole("heading", { name: "developer" }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("you-developer-docs")).toHaveAttribute(
      "href",
      "/developer/docs",
    );
    expect(screen.getByTestId("you-developer-oauthClients")).toHaveAttribute(
      "href",
      "/developer/oauth-clients",
    );
    expect(screen.queryByTestId("you-developer-vendors")).toBeNull();
    expect(screen.queryByTestId("you-buy-credits")).toBeNull();
    expect(screen.queryByTestId("you-logout")).toBeNull();
  });

  it("shows gated developer vendors when enabled", () => {
    render(<YouDeveloperStackClient showDeveloperVendors={true} />);

    expect(screen.getByTestId("you-developer-vendors")).toHaveAttribute(
      "href",
      "/developer/vendors",
    );
  });

  it("lists help actions that open shared help destinations", () => {
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);

    render(<YouHelpStackClient />);

    expect(screen.getByRole("heading", { name: "help" })).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("you-help-documentation"));
    expect(openSpy).toHaveBeenCalledWith(
      "https://www.masumi.network/dev/sokosumi/documentation",
      "_blank",
      "noopener,noreferrer",
    );

    openSpy.mockRestore();
  });

  it("lists legal links and cookie consent on the Legal stack", () => {
    render(<YouLegalStackClient />);

    expect(screen.getByRole("heading", { name: "legal" })).toBeInTheDocument();
    expect(screen.getByTestId("you-legal-termsOfService")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("you-cookie-consent"));
    expect(openConsentPreferencesMock).toHaveBeenCalled();
  });
});
