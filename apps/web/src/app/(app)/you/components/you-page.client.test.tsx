import type { SessionUser } from "@sokosumi/utils";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    [key, ...Object.values(values ?? {})].join(" "),
}));

const pushMock = vi.fn();
const showLogoutModalMock = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock }),
}));

vi.mock("@/components/modals/global-modals-context", () => ({
  useGlobalModalsContext: () => ({ showLogoutModal: showLogoutModalMock }),
}));

vi.mock("@/hooks/effects/use-self-presence", () => ({
  useSelfPresence: () => "online",
}));

let scopeProjectId: string | null = null;
let announcements: { id: string; bodyMarkdown: string }[] = [];
let badgeState = "none";

vi.mock("@/app/components/project-scope/use-project-scope", async () => {
  const { scopedHref } = await import(
    "@/app/components/project-scope/project-scope-href"
  );
  return {
    useProjectScope: () => ({
      hrefFor: (href: string) => scopedHref(href, scopeProjectId),
    }),
  };
});

// Each has its own tests; here only that Menu shows it matters.
vi.mock(
  "@/app/components/workspace-switcher/workspace-switcher-menu.client",
  () => ({
    default: ({ placement }: { placement: string }) => (
      <button type="button" data-testid="workspace-switcher">
        {placement}
      </button>
    ),
  }),
);

vi.mock("@/app/components/notice-dialog-context", () => ({
  useNoticeDialog: () => ({
    announcementNotices: announcements,
    openNotice: vi.fn(),
    dismissNotice: vi.fn(),
  }),
}));

vi.mock("@/app/components/sidebar/components/feature-badges", () => ({
  useNewBadgeState: () => badgeState,
}));

vi.mock("@/components/analytics/cookie-banner", () => ({
  openConsentPreferences: vi.fn(),
}));

import type { MemberWithOrganization } from "@sokosumi/core-client";
import { resolveMobileAppBackTarget } from "@/app/components/mobile-app-chrome";
import { NAV_DESTINATIONS } from "@/app/components/sidebar/components/sidebar-sections";
import { YouPageClient } from "@/app/you/components/you-page.client";
import { CoreNetworkProvider } from "@/contexts/core-network-context";

const sessionUser: SessionUser = {
  id: "user_1",
  name: "Patrick Tobler",
  email: "patrick@example.com",
  emailVerified: true,
  image: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  termsAccepted: true,
  marketingOptIn: false,
};

const members: MemberWithOrganization[] = [];

const defaultAdminSettingsChrome = {
  adminMenuEnabled: true,
  members,
  activeOrganizationId: null as string | null,
  showDeveloperVendors: false,
};

function renderYouPage(
  overrides: Partial<React.ComponentProps<typeof YouPageClient>> = {},
) {
  return render(
    <YouPageClient
      sessionUser={sessionUser}
      planName="Pro"
      totalCredits={15_750}
      extraCredits={15_750}
      creditUsage={null}
      subscriptionPeriodEndMs={null}
      currentTimestampMs={1_700_000_000_000}
      lowCreditsThreshold={100}
      buyCreditsLabel="getMoreCredits"
      buyCreditsPath="/billing?tab=credits"
      adminSettingsChrome={defaultAdminSettingsChrome}
      {...overrides}
    />,
  );
}

describe("YouPageClient", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    announcements = [];
    badgeState = "none";
  });

  it("renders identity with status and plan under the email", () => {
    renderYouPage();

    const shell = screen.getByTestId("you-page");
    expect(shell).toBeInTheDocument();
    // Fills the width like every app page (DESIGN.md, Fill the width).
    expect(shell.className).not.toContain("max-w-");
    expect(shell.className).not.toContain("px-4");
    expect(shell.className).not.toMatch(/\bp[txy]?-/);
    expect(shell.className).toContain("pb-6");
    expect(shell.className).not.toContain("max-w-lg");
    expect(
      screen.getByRole("heading", { name: "Patrick Tobler" }),
    ).toBeInTheDocument();
    expect(screen.getByText("patrick@example.com")).toBeInTheDocument();
    expect(screen.queryByTestId("you-workspace-switch")).toBeNull();

    const statusPlan = screen.getByTestId("you-status-plan");
    expect(statusPlan).toBeInTheDocument();
    expect(statusPlan.className).toBe("flex items-center gap-2");
    expect(statusPlan).toHaveTextContent("online");
    expect(statusPlan).toHaveTextContent("Pro");
    expect(
      screen
        .getByText("patrick@example.com")
        .compareDocumentPosition(statusPlan) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.queryByText(/balanceCreditsLabel/)).not.toBeInTheDocument();
    expect(screen.getByTestId("credits-additional")).toHaveTextContent(
      "additionalCreditsHero 15750",
    );
    expect(screen.queryByText("monthlyUsageLimit")).not.toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
  });

  it("shows a large avatar with initials", () => {
    renderYouPage();

    expect(screen.getByText("PT")).toBeInTheDocument();
  });

  it("navigates to buy credits from the affordance", () => {
    renderYouPage();

    fireEvent.click(screen.getByTestId("you-buy-credits"));

    expect(pushMock).toHaveBeenCalledWith("/billing?tab=credits");
  });

  it("links Credit History right after the buy credits button", () => {
    renderYouPage();

    const history = screen.getByTestId("you-history");

    expect(history).toHaveAttribute("href", "/history");
    expect(
      screen.getByTestId("you-buy-credits").compareDocumentPosition(history) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  // Phones have no sidebar: a page missing here cannot be reached.
  describe("destinations", () => {
    const inOrganization = {
      ...defaultAdminSettingsChrome,
      activeOrganizationId: "org-1",
    };
    const mailboxes = {
      manages: true,
      openable: [
        {
          id: "mailbox-1",
          address: "support@example.com",
          displayName: "Support",
          unreadThreadCount: 3,
        },
      ],
    };
    // Written out, in page order: read from NAV_DESTINATIONS, a wrong address
    // there would pass.
    const pages: [key: string, href: string][] = [
      ["task-manager", "/tasks"],
      ["schedules", "/schedules"],
      ["agents", "/agents"],
      ["soko-bot", "/personal-assistant"],
      ["connections", "/connections"],
      ["omi", "/omi"],
      ["calendar", "/calendar"],
      ["calendar-connections", "/calendar/connections"],
      ["drive", "/drive"],
      ["tables", "/tables"],
      ["contacts", "/contacts"],
      ["company", "/company"],
      ["company-team", "/company/team"],
      ["company-profile", "/company/profile"],
      ["company-holidays", "/company/holidays"],
      ["company-data-rooms", "/company/data-rooms"],
      ["company-fundraising", "/company/fundraising"],
      ["studio", "/studio"],
      ["tiktok-studio", "/tiktok-studio"],
      ["social", "/social"],
      ["newsletter", "/newsletter"],
      ["ads", "/ads"],
      ["seo", "/seo"],
      ["competitors", "/competitors"],
    ];
    const keys = pages.map(([key]) => key);
    const companyKeys = keys.filter((key) => key.startsWith("company"));
    const managerKeys = ["company-profile", "company-fundraising"];
    const everything = { newsletterEnabled: true, omiBetaEnabled: true };

    it.each([
      {
        who: "an admin",
        props: {
          ...everything,
          companyManage: true,
          adminSettingsChrome: inOrganization,
        },
        hidden: [] as string[],
      },
      {
        who: "a member",
        props: { ...everything, adminSettingsChrome: inOrganization },
        hidden: managerKeys,
      },
      {
        who: "a personal workspace",
        props: everything,
        hidden: companyKeys,
      },
      {
        who: "a reader without beta access",
        props: { companyManage: true, adminSettingsChrome: inOrganization },
        hidden: ["newsletter", "omi"],
      },
    ])("lists every page $who can open", ({ props, hidden }) => {
      renderYouPage(props);

      const rows = screen
        .getAllByRole("link")
        .map((link) => [
          link.dataset.testid?.replace("you-", "") ?? "",
          link.getAttribute("href"),
        ])
        .filter(([key]) => keys.includes(key ?? ""));
      expect(rows).toEqual(pages.filter(([key]) => !hidden.includes(key)));
    });

    // Tasks keeps its own tab; every other row returns to this page.
    it("opens only pages whose Back is this page", () => {
      renderYouPage({
        ...everything,
        companyManage: true,
        mailboxes,
        adminSettingsChrome: inOrganization,
      });

      const elsewhere = screen
        .getAllByRole("link")
        .map(
          (link) => new URL(link.getAttribute("href") ?? "", "https://x.test"),
        )
        .filter(({ origin }) => origin === "https://x.test")
        .filter(
          ({ pathname, searchParams }) =>
            resolveMobileAppBackTarget(pathname, searchParams)?.href !== "/you",
        )
        .map(({ pathname }) => pathname);
      expect(elsewhere).toEqual(["/tasks"]);
    });

    it("knows every page of the sidebar", () => {
      // Mailboxes has a row for each Mailbox instead, tested below.
      expect(keys.toSorted()).toEqual(
        NAV_DESTINATIONS.map(({ key }) => key)
          .filter((key) => key !== "mailboxes")
          .toSorted(),
      );
    });

    it("names Content Studio and Competitors", () => {
      renderYouPage();

      expect(screen.getByTestId("you-studio")).toHaveTextContent(
        "contentStudio",
      );
      expect(screen.getByTestId("you-competitors")).toHaveTextContent(
        "competitors",
      );
    });

    it("lists the reader's Mailboxes with their unread threads", () => {
      renderYouPage({ mailboxes });

      expect(screen.getByTestId("you-allMailboxes")).toHaveAttribute(
        "href",
        "/mailboxes",
      );
      const mailbox = screen.getByTestId("you-mailbox-1");
      expect(mailbox).toHaveAttribute("href", "/mailboxes/mailbox-1");
      expect(mailbox).toHaveTextContent("Support");
      expect(mailbox).toHaveTextContent("unreadMailThreads 3");
    });

    it("marks a page with a running Badge campaign as New", () => {
      badgeState = "visible";
      renderYouPage();
      expect(screen.getByTestId("you-soko-bot")).toHaveTextContent("new");
    });
  });

  it("holds the workspace switcher and the announcement on phones only", () => {
    announcements = [{ id: "n-1", bodyMarkdown: "# Meet Tables" }];
    renderYouPage();

    const switcher = screen.getByTestId("workspace-switcher");
    expect(switcher).toHaveTextContent("menu");
    expect(switcher.closest(".md\\:hidden")).not.toBeNull();
    expect(screen.getByRole("article").className).toContain("md:hidden");
  });

  it("keeps the selected project on the TikTok Studio row, like the sidebar", () => {
    scopeProjectId = "p-1";
    try {
      renderYouPage();
      expect(screen.getByTestId("you-tiktok-studio")).toHaveAttribute(
        "href",
        "/tiktok-studio?projectId=p-1",
      );
    } finally {
      scopeProjectId = null;
    }
  });

  it("shows Admin alone before account links when admin is enabled", () => {
    renderYouPage();

    const admin = screen.getByTestId("you-admin");
    const account = screen.getByTestId("you-account");
    const logout = screen.getByTestId("you-logout");

    expect(admin).toHaveAttribute("href", "/admin");
    expect(account).toHaveAttribute("href", "/account");
    expect(screen.queryByTestId("you-settings")).toBeNull();
    expect(
      admin.compareDocumentPosition(account) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      account.compareDocumentPosition(logout) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("flattens account and drill triggers onto the root menu", () => {
    renderYouPage();

    expect(screen.queryByTestId("you-settings")).toBeNull();
    expect(screen.getByTestId("you-account")).toHaveAttribute(
      "href",
      "/account",
    );
    expect(screen.getByTestId("you-billing")).toHaveAttribute(
      "href",
      "/billing",
    );
    expect(screen.getByTestId("you-connections")).toHaveAttribute(
      "href",
      "/connections",
    );
    expect(screen.getByTestId("you-developer")).toBeInTheDocument();
    expect(screen.getByTestId("you-help")).toBeInTheDocument();
    expect(screen.getByTestId("you-legal")).toBeInTheDocument();
    expect(screen.getByTestId("you-buy-credits")).toBeInTheDocument();
    expect(screen.getByTestId("you-logout")).toBeInTheDocument();
  });

  // The header bell is the inbox, also called Notifications.
  it("names the notification settings row apart from the inbox", () => {
    renderYouPage();

    const row = screen.getByTestId("you-notifications");
    expect(row).toHaveAttribute("href", "/account/notifications");
    expect(row).toHaveTextContent("notificationSettings");
  });

  it("navigates to an account destination from the flattened account link", () => {
    renderYouPage();

    fireEvent.click(screen.getByTestId("you-account"));

    expect(screen.getByTestId("you-account")).toHaveAttribute(
      "href",
      "/account",
    );
  });

  it("opens Developer, Help, and Legal as stacked routes under You", () => {
    renderYouPage();

    expect(screen.getByTestId("you-developer")).toHaveAttribute(
      "href",
      "/you/developer",
    );
    expect(screen.getByTestId("you-help")).toHaveAttribute("href", "/you/help");
    expect(screen.getByTestId("you-legal")).toHaveAttribute(
      "href",
      "/you/legal",
    );
    expect(screen.queryByTestId("you-drill-section")).toBeNull();
    expect(screen.queryByTestId("you-drill-back")).toBeNull();
    expect(screen.getByTestId("you-buy-credits")).toBeInTheDocument();
    expect(screen.getByTestId("you-logout")).toBeInTheDocument();
    expect(screen.getByTestId("you-drive")).toBeInTheDocument();
  });

  it("hides Admin when adminMenuEnabled is false", () => {
    renderYouPage({
      adminSettingsChrome: {
        ...defaultAdminSettingsChrome,
        adminMenuEnabled: false,
      },
    });

    expect(screen.queryByTestId("you-admin")).toBeNull();
    expect(screen.queryByTestId("you-settings")).toBeNull();
    expect(screen.getByTestId("you-account")).toBeInTheDocument();
    expect(screen.getByTestId("you-logout")).toBeInTheDocument();
  });

  it("uses a plain link style and the logout confirmation flow", () => {
    renderYouPage();

    const logout = screen.getByTestId("you-logout");
    expect(logout.className).not.toContain("bg-destructive");
    expect(logout.className).toContain("px-0");
    expect(logout.className).toContain("justify-center");

    fireEvent.click(logout);

    expect(showLogoutModalMock).toHaveBeenCalledWith({
      id: "user_1",
      email: "patrick@example.com",
    });
  });

  it("shows additional credits plus plan-cycle remaining on You and never extra-row copy", () => {
    renderYouPage({
      extraCredits: 51_162,
      creditUsage: {
        percentageUsed: 25,
        remaining: 750,
        total: 1_000,
        used: 250,
      },
    });

    expect(screen.getByTestId("credits-cycle-overview")).toBeInTheDocument();
    const monthlyHeading = screen.getByText("monthlyUsageLimit");
    const additional = screen.getByTestId("credits-additional");
    expect(
      monthlyHeading.compareDocumentPosition(additional) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(additional).toHaveTextContent("additionalCreditsHero 51162");
    expect(screen.getByText("additionalCreditsLabel")).toBeInTheDocument();
    expect(screen.getByText("creditsRemainingHero 750")).toBeInTheDocument();
    expect(screen.queryByText("extraCredits")).not.toBeInTheDocument();
    expect(screen.queryByText("totalBalanceLabel")).not.toBeInTheDocument();
    expect(screen.queryByText("totalAvailableLabel")).not.toBeInTheDocument();
  });

  it("hides credit balance overview on Preprod", () => {
    render(
      <CoreNetworkProvider network="preprod">
        <YouPageClient
          sessionUser={sessionUser}
          planName="Pro"
          totalCredits={42}
          extraCredits={51_162}
          creditUsage={{
            percentageUsed: 25,
            remaining: 750,
            total: 1_000,
            used: 250,
          }}
          subscriptionPeriodEndMs={null}
          currentTimestampMs={1_700_000_000_000}
          lowCreditsThreshold={100}
          buyCreditsLabel="getMoreCredits"
          buyCreditsPath="/billing?tab=credits"
          adminSettingsChrome={defaultAdminSettingsChrome}
        />
      </CoreNetworkProvider>,
    );

    expect(
      screen.queryByTestId("credits-cycle-overview"),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/51162/)).not.toBeInTheDocument();
    expect(screen.queryByText("monthlyUsageLimit")).not.toBeInTheDocument();
  });
});
