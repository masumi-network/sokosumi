import { MemberRole } from "@sokosumi/core-client";
import {
  SOCIAL_PUBLIC_PROVIDERS,
  socialProvidersForWorkspace,
} from "@sokosumi/utils";
import { expectConsole } from "@sokosumi/utils/test-console";
import { render, screen } from "@testing-library/react";
import { useLayoutEffect, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useSocialProviderAvailability } from "@/contexts/social-provider-availability-context";

const { layoutEffects } = vi.hoisted(() => ({ layoutEffects: [] as string[] }));
const readRouteSessionMock = vi.fn();
const getMyWorkspacesMock =
  vi.fn<
    typeof import("@/lib/services/user.service").userService.getRenderWorkspaces
  >();
const hasAssignedOrganizationSeatMock = vi.fn();
const privateCachedAppSidebarMock = vi.fn();
const workspaceSwitcherProviderMock = vi.fn();
const isNewsletterEnabledMock = vi.fn();
const mailboxNavigationMock = vi.fn();
const getRequestPathMock = vi.fn();
const redirectMock = vi.fn((path: string) => {
  throw new Error(`REDIRECT:${path}`);
});

const connectionMock = vi.fn(async () => undefined);
vi.mock("next/server", () => ({ connection: () => connectionMock() }));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => redirectMock(path),
}));

vi.mock("@/lib/auth/auth.server", () => ({
  signInRedirectPath: async () => "/signin?returnUrl=%2F",
  getRequestPath: () => getRequestPathMock(),
}));

vi.mock("@/lib/auth/route-session", () => ({
  readRenderRouteSession: (...args: unknown[]) => readRouteSessionMock(...args),
}));

vi.mock("@sokosumi/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sokosumi/utils")>()),
  hasAdminRole: () => false,
}));

vi.mock("@/lib/services/organization-seat.service", () => ({
  organizationSeatService: {
    hasAssignedSeat: (...args: unknown[]) =>
      hasAssignedOrganizationSeatMock(...args),
  },
}));

vi.mock("@/lib/services/user.service", () => ({
  userService: {
    getRenderWorkspaces: () => getMyWorkspacesMock(),
  },
}));

vi.mock("@/lib/clients/core.client", () => ({
  coreClient: { getMyBadgeCampaigns: async () => [] },
}));

vi.mock("@/lib/newsletter-access.server", () => ({
  isNewsletterEnabled: () => isNewsletterEnabledMock(),
}));
vi.mock("@/lib/services/mailbox.service", () => ({
  mailboxService: { navigation: () => mailboxNavigationMock() },
}));

vi.mock("@/app/chat/components/authenticated-room-cache", () => ({
  AuthenticatedRoomCache: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
}));

// Heavy chrome deps — not exercised by gate redirect tests.
vi.mock("../sidebar/components/mailbox-unread.client", () => ({
  MailboxUnreadProvider: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
}));
vi.mock("../sidebar/components/feature-badges", () => ({
  FeatureBadgesProvider: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
}));
vi.mock("@/contexts/notification-provider", () => ({
  NotificationProvider: ({
    children,
    userId,
  }: {
    children: React.ReactNode;
    userId: string;
  }) => {
    // Like the real provider's notifications, this stays until a remount.
    const [firstUserId] = useState(userId);
    return <div data-testid="notifications-of">{[firstUserId, children]}</div>;
  },
}));
vi.mock("@/contexts/org-presence-provider", () => ({
  OrgPresenceProvider: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
}));
vi.mock("@/contexts/account-notice-provider", () => ({
  AccountNoticeProvider: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
}));
vi.mock("@/contexts/organization-seat-context", () => ({
  OrganizationSeatContext: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
}));
vi.mock("@/app/components/history-search-dialog-provider", () => ({
  HistorySearchDialogProvider: ({
    children,
  }: {
    children: React.ReactNode;
  }) => <>{children}</>,
}));
vi.mock(
  "@/app/components/workspace-switcher/workspace-switcher.client",
  () => ({
    WorkspaceSwitcherProvider: ({
      children,
      ...props
    }: {
      children: React.ReactNode;
    }) => {
      workspaceSwitcherProviderMock(props);
      return <>{children}</>;
    },
  }),
);
vi.mock(
  "@/app/components/sidebar/components/sidebar-edge-handle.client",
  () => ({
    SidebarEdgeHandle: () => null,
  }),
);
vi.mock("../sidebar-deferred-account", () => ({
  default: () => null,
  SidebarAccountChipFallback: () => null,
}));
vi.mock("../private-cached-app-sidebar", () => ({
  default: (props: unknown) => {
    privateCachedAppSidebarMock(props);
    return null;
  },
}));
vi.mock("../header", () => ({
  default: () => {
    useLayoutEffect(() => void layoutEffects.push("header"), []);
    return null;
  },
}));
vi.mock("../app-shell-overlays", () => ({
  default: () => null,
}));
vi.mock("../app-mobile-chrome.client", () => ({
  AppMobileChrome: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
}));
vi.mock("../account-notice-toast.client", () => ({
  AccountNoticeToast: () => null,
}));
vi.mock("../notice-dialog-context", () => ({
  NoticeDialogProvider: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
}));
vi.mock("../notification-toaster.client", () => ({
  NotificationToaster: () => null,
}));
vi.mock("../auth-session-hydrator.client", () => ({
  AuthSessionHydrator: () => {
    useLayoutEffect(() => void layoutEffects.push("session"), []);
    return null;
  },
}));
vi.mock("@/components/emergency-dialog/emergency-dialog", () => ({
  EmergencyDialog: () => null,
}));

vi.mock("@/components/warm-likely-pages.client", () => ({
  WarmLikelyPages: () => null,
}));
vi.mock("@/components/impersonation/impersonation-banner", () => ({
  ImpersonationBanner: () => null,
}));

function SocialProviderProbe() {
  const { enabledProviders } = useSocialProviderAvailability();
  return <div data-testid="social-providers">{enabledProviders.join(",")}</div>;
}

describe("AuthenticatedAppFrame workspace gate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    readRouteSessionMock.mockResolvedValue({
      status: "authenticated",
      session: {
        user: { id: "user-1", role: "user" },
        session: { id: "session-1", activeOrganizationId: null },
      },
    });
    hasAssignedOrganizationSeatMock.mockResolvedValue(true);
    isNewsletterEnabledMock.mockResolvedValue(false);
    mailboxNavigationMock.mockResolvedValue({
      openable: [],
      manages: false,
    });
    getMyWorkspacesMock.mockResolvedValue({
      workspaces: [null, "utxo", "other"].map((slug) => ({
        id: slug ?? "personal",
        kind: slug ? "organization" : "personal",
        name: slug ?? "Personal",
        organizationId: slug,
        slug,
        role: slug ? MemberRole.MEMBER : null,
        memberCount: slug ? 2 : null,
        enabledSocialProviders: [
          ...socialProvidersForWorkspace({ organizationSlug: slug }),
        ],
        logo: null,
        websiteUrl: null,
        preferred: slug === null,
        canUsePreprod: false,
      })),
      pendingInvitationCount: 0,
    });
    getRequestPathMock.mockResolvedValue("/");
  });

  it("reads no session or Workspaces before the request is live, so a prefetch keeps no outage", async () => {
    connectionMock.mockReturnValueOnce(new Promise(() => {}));
    const { default: AuthenticatedAppFrame } = await import(
      "../authenticated-app-frame"
    );

    void AuthenticatedAppFrame({ children: <div>app</div> });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(readRouteSessionMock).not.toHaveBeenCalled();
    expect(getMyWorkspacesMock).not.toHaveBeenCalled();
  });

  it("redirects not-ready users to the workspace gate before chrome", async () => {
    getMyWorkspacesMock.mockResolvedValue({
      workspaces: [],
      pendingInvitationCount: 0,
    });

    const { default: AuthenticatedAppFrame } = await import(
      "../authenticated-app-frame"
    );

    await expect(
      AuthenticatedAppFrame({ children: <div>app</div> }),
    ).rejects.toThrow("REDIRECT:/setup");
    expect(redirectMock).toHaveBeenCalledWith("/setup");
  });

  it("carries the requested path and its query to the workspace gate", async () => {
    getRequestPathMock.mockResolvedValue("/chat/join/abc?ref=mail&x=1");
    getMyWorkspacesMock.mockResolvedValue({
      workspaces: [],
      pendingInvitationCount: 0,
    });

    const { default: AuthenticatedAppFrame } = await import(
      "../authenticated-app-frame"
    );

    await expect(
      AuthenticatedAppFrame({ children: <div>app</div> }),
    ).rejects.toThrow("REDIRECT:");
    expect(redirectMock).toHaveBeenCalledWith(
      "/setup?next=%2Fchat%2Fjoin%2Fabc%3Fref%3Dmail%26x%3D1",
    );
  });

  it.each([
    ["was on a deleted personal workspace", null],
    ["names an organization the person was removed from", "removed"],
  ])(
    "sends a session that %s to the workspace choice",
    async (_label, activeOrganizationId) => {
      const data = await getMyWorkspacesMock();
      getMyWorkspacesMock.mockResolvedValue({
        ...data,
        workspaces: data.workspaces.filter(({ kind }) => kind !== "personal"),
      });
      readRouteSessionMock.mockResolvedValue({
        status: "authenticated",
        session: {
          user: { id: "user-1", role: "user" },
          session: { id: "session-1", activeOrganizationId },
        },
      });
      getRequestPathMock.mockResolvedValue("/calendar/connections");
      const { default: AuthenticatedAppFrame } = await import(
        "../authenticated-app-frame"
      );

      await expect(
        AuthenticatedAppFrame({ children: <div>app</div> }),
      ).rejects.toThrow(
        "REDIRECT:/setup/workspace?next=%2Fcalendar%2Fconnections",
      );
    },
  );

  it("redirects when the workspaces read fails (fail closed)", async () => {
    expectConsole("error", "Failed to load workspace access for app frame");
    getMyWorkspacesMock.mockRejectedValue(new Error("Core answered 503"));

    const { default: AuthenticatedAppFrame } = await import(
      "../authenticated-app-frame"
    );

    await expect(
      AuthenticatedAppFrame({ children: <div>app</div> }),
    ).rejects.toThrow("REDIRECT:/setup");
  });

  it("allows ready users through to the app chrome", async () => {
    const { default: AuthenticatedAppFrame } = await import(
      "../authenticated-app-frame"
    );

    const ui = await AuthenticatedAppFrame({ children: <div>app</div> });
    render(ui);
    expect(redirectMock).not.toHaveBeenCalled();
    expect(ui).toBeTruthy();
    // The sidebar no longer takes a Calendar flag: everyone sees Calendar.
    expect(privateCachedAppSidebarMock.mock.calls[0]?.[0]).not.toHaveProperty(
      "calendarMenuEnabled",
    );
  });

  // One Workspace switcher owner for the sidebar and the top bar, fed by the
  // frame's own workspaces read rather than a second one of its own.
  it("hands the Workspace switcher the frame's workspaces", async () => {
    const { default: AuthenticatedAppFrame } = await import(
      "../authenticated-app-frame"
    );

    render(await AuthenticatedAppFrame({ children: <div>app</div> }));

    expect(workspaceSwitcherProviderMock).toHaveBeenCalledOnce();
    const [props] = workspaceSwitcherProviderMock.mock.calls[0] ?? [];
    expect(props).toMatchObject({
      sessionUser: { id: "user-1" },
      activeOrganizationId: null,
    });
    expect(props.workspaces.map(({ name }: { name: string }) => name)).toEqual([
      "Personal",
      "utxo",
      "other",
    ]);
    expect(getMyWorkspacesMock).toHaveBeenCalled();
  });

  it.each([true, false])(
    "hands the sidebar the workspace Newsletter availability: %s",
    async (enabled) => {
      isNewsletterEnabledMock.mockResolvedValue(enabled);

      const { default: AuthenticatedAppFrame } = await import(
        "../authenticated-app-frame"
      );
      render(await AuthenticatedAppFrame({ children: <div>app</div> }));

      expect(privateCachedAppSidebarMock.mock.calls[0]?.[0]).toMatchObject({
        newsletterEnabled: enabled,
      });
    },
  );

  it("hands the sidebar the reader's Mailbox navigation", async () => {
    const mailboxes = {
      openable: [
        { id: "mb-1", displayName: "Support", address: "support@mail.test" },
      ],
      manages: true,
    };
    mailboxNavigationMock.mockResolvedValue(mailboxes);

    const { default: AuthenticatedAppFrame } = await import(
      "../authenticated-app-frame"
    );
    render(await AuthenticatedAppFrame({ children: <div>app</div> }));

    expect(privateCachedAppSidebarMock.mock.calls[0]?.[0]).toMatchObject({
      mailboxes,
    });
  });

  it("hands the session to the client before the header's layout effects run", async () => {
    layoutEffects.length = 0;
    const { default: AuthenticatedAppFrame } = await import(
      "../authenticated-app-frame"
    );

    render(await AuthenticatedAppFrame({ children: <div>app</div> }));

    expect(layoutEffects).toEqual(["session", "header"]);
  });

  it("starts notifications afresh when another person signs in", async () => {
    const { default: AuthenticatedAppFrame } = await import(
      "../authenticated-app-frame"
    );
    const { rerender } = render(
      await AuthenticatedAppFrame({ children: null }),
    );
    expect(screen.getByTestId("notifications-of")).toHaveTextContent("user-1");

    readRouteSessionMock.mockResolvedValue({
      status: "authenticated",
      session: {
        user: { id: "user-2", role: "user" },
        session: { id: "session-2", activeOrganizationId: null },
      },
    });
    rerender(await AuthenticatedAppFrame({ children: null }));

    expect(screen.getByTestId("notifications-of")).toHaveTextContent("user-2");
  });

  it.each([
    [null, SOCIAL_PUBLIC_PROVIDERS],
    ["utxo", SOCIAL_PUBLIC_PROVIDERS],
    ["other", SOCIAL_PUBLIC_PROVIDERS],
  ] as const)(
    "supplies the active workspace's Social providers: %s",
    async (activeOrganizationId, enabledProviders) => {
      readRouteSessionMock.mockResolvedValue({
        status: "authenticated",
        session: {
          user: { id: "user-1", role: "user" },
          session: { id: "session-1", activeOrganizationId },
        },
      });
      const { default: AuthenticatedAppFrame } = await import(
        "../authenticated-app-frame"
      );

      render(
        await AuthenticatedAppFrame({ children: <SocialProviderProbe /> }),
      );

      expect(screen.getByTestId("social-providers").textContent).toBe(
        enabledProviders.join(","),
      );
    },
  );
});

vi.mock("@/app/components/sidebar/components/global-rail.client", () => ({
  GlobalRail: () => null,
}));

vi.mock(
  "@/app/components/workspace-switcher/workspace-switcher-menu.client",
  () => ({ default: () => null }),
);

vi.mock(
  "@/app/components/sidebar/components/sidebar-search-button.client",
  () => ({
    SidebarSearchButton: () => null,
  }),
);
vi.mock(
  "@/app/components/sidebar/components/sidebar-new-task-button.client",
  () => ({
    SidebarNewTaskButton: () => null,
  }),
);
