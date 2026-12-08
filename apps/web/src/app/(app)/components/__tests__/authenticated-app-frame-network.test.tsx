import type { ReactElement, ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const WORKSPACE_A = "0198f7a4-2b7e-7c11-8d5a-3f1e9a6b4c01";

const getRequestNetworkMock = vi.fn();

vi.mock("next/server", () => ({ connection: async () => undefined }));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`REDIRECT:${path}`);
  },
}));

vi.mock("@/lib/network/request-network.server", () => ({
  getRequestNetwork: () => getRequestNetworkMock(),
}));

vi.mock("@/lib/auth/auth.server", () => ({
  signInRedirectPath: async () => "/signin",
  getRequestPath: async () => "/",
}));

vi.mock("@/lib/auth/route-session", () => ({
  readRenderRouteSession: async () => ({
    status: "authenticated",
    session: {
      user: { id: "user-1", role: "user" },
      session: { id: "session-1", activeOrganizationId: null },
    },
  }),
}));

vi.mock("@/lib/services/organization-seat.service", () => ({
  organizationSeatService: { hasAssignedSeat: async () => true },
}));

vi.mock("@/lib/services/user.service", () => ({
  userService: {
    getRenderWorkspaces: async () => ({
      workspaces: [{ kind: "personal", organizationId: null }],
      pendingInvitationCount: 0,
    }),
  },
}));

vi.mock("@/lib/clients/core.client", () => ({
  coreClient: { getMyBadgeCampaigns: async () => [] },
}));

vi.mock("@/lib/newsletter-access.server", () => ({
  isNewsletterEnabled: async () => false,
}));

// The chrome around the hydrator is not under test; these keep the frame's
// import light.
vi.mock("@/app/chat/components/authenticated-room-cache", () => ({
  AuthenticatedRoomCache: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
}));

// Heavy chrome deps — not exercised by gate redirect tests.
vi.mock("../sidebar/components/feature-badges", () => ({
  FeatureBadgesProvider: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
}));
vi.mock("@/contexts/notification-provider", () => ({
  NotificationProvider: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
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
      void props;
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
vi.mock("../private-cached-app-sidebar", () => ({
  default: (props: unknown) => {
    void props;
    return null;
  },
}));
vi.mock("../header", () => ({
  default: () => null,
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
  AuthSessionHydrator: () => null,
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

async function renderFrame() {
  const { default: AuthenticatedAppFrame } = await import(
    "../authenticated-app-frame"
  );
  // Same module instance as the frame's, after `resetModules`.
  const { CoreNetworkHydrator } = await import(
    "../core-network-hydrator.client"
  );
  const frame = (await AuthenticatedAppFrame({
    children: <div>app</div>,
  })) as ReactElement<{ children: ReactNode[]; network: string }>;
  expect(frame.type).toBe(
    (await import("@/contexts/core-network-context")).CoreNetworkProvider,
  );
  return {
    children: frame.props.children,
    network: frame.props.network,
    CoreNetworkHydrator,
  };
}

describe("AuthenticatedAppFrame Network hydrator", () => {
  beforeEach(() => {
    vi.resetModules();
    getRequestNetworkMock.mockReset();
  });

  it("renders no hydrator for a Mainnet decision", async () => {
    getRequestNetworkMock.mockResolvedValue({
      network: "mainnet",
      workspaceId: null,
    });

    const { children, network, CoreNetworkHydrator } = await renderFrame();
    expect(network).toBe("mainnet");

    expect(
      children.filter(
        (child) => (child as ReactElement | null)?.type === CoreNetworkHydrator,
      ),
    ).toEqual([]);
  });

  it("renders the hydrator, ahead of the chrome, for a Preprod decision", async () => {
    getRequestNetworkMock.mockResolvedValue({
      network: "preprod",
      workspaceId: WORKSPACE_A,
    });

    const { children, network, CoreNetworkHydrator } = await renderFrame();
    expect(network).toBe("preprod");
    const hydrators = children.filter(
      (child) => (child as ReactElement | null)?.type === CoreNetworkHydrator,
    ) as ReactElement<{ workspaceId: string }>[];

    expect(hydrators).toHaveLength(1);
    expect(hydrators[0]?.props.workspaceId).toBe(WORKSPACE_A);
    expect(children.indexOf(hydrators[0] as ReactNode)).toBeLessThan(
      children.length - 1,
    );
  });
});
