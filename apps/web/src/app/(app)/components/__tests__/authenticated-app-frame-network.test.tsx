import { render } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const WORKSPACE_A = "0198f7a4-2b7e-7c11-8d5a-3f1e9a6b4c01";

const getRequestNetworkMock = vi.fn();
const headerPropsMock = vi.fn();
const setNetworkActionMock = vi.fn();
let canUsePreprod = false;
let cookieHeader = "";

vi.mock("next/headers", () => ({
  headers: async () => new Headers({ cookie: cookieHeader }),
}));

vi.mock("@/lib/actions/network/set-network-action", () => ({
  setNetworkAction: (...args: unknown[]) => setNetworkActionMock(...args),
}));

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
      workspaces: [{ kind: "personal", organizationId: null, canUsePreprod }],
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
vi.mock("@/lib/services/mailbox.service", () => ({
  mailboxService: {
    navigation: async () => ({ openable: [], manages: false }),
  },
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
  default: (props: { className?: string; isPreprod?: boolean }) => {
    headerPropsMock(props);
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
  const { CoreNetworkHydrator, NetworkSync } = await import(
    "../core-network-hydrator.client"
  );
  const { NetworkSwitchPrompt } = await import(
    "../network-switch-prompt.client"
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
    NetworkSync,
    NetworkSwitchPrompt,
  };
}

function collectElements(
  node: ReactNode,
  predicate: (el: ReactElement<Record<string, unknown>>) => boolean,
  out: ReactElement<Record<string, unknown>>[] = [],
): ReactElement<Record<string, unknown>>[] {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const item of node) collectElements(item, predicate, out);
    return out;
  }
  const el = node as ReactElement<Record<string, unknown>>;
  if (predicate(el)) out.push(el);
  if (el.props && "children" in el.props) {
    collectElements(el.props.children as ReactNode, predicate, out);
  }
  return out;
}

describe("AuthenticatedAppFrame Network hydrator", () => {
  beforeEach(() => {
    vi.resetModules();
    getRequestNetworkMock.mockReset();
    headerPropsMock.mockReset();
    setNetworkActionMock.mockReset();
    canUsePreprod = false;
    cookieHeader = "";
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("renders no hydrator, no strip, no cookie write, and unchanged layout classes for a Mainnet decision", async () => {
    getRequestNetworkMock.mockResolvedValue({
      network: "mainnet",
      workspaceId: null,
    });
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const initialCookie = document.cookie;

    const {
      children,
      network,
      CoreNetworkHydrator,
      NetworkSync,
      NetworkSwitchPrompt,
    } = await renderFrame();
    expect(network).toBe("mainnet");

    expect(
      children.filter(
        (child) => (child as ReactElement | null)?.type === CoreNetworkHydrator,
      ),
    ).toEqual([]);
    expect(
      children.filter(
        (child) => (child as ReactElement | null)?.type === NetworkSync,
      ),
    ).toEqual([]);
    expect(
      collectElements(children, (el) => el.type === NetworkSwitchPrompt),
    ).toEqual([]);

    const headers = collectElements(
      children,
      (el) =>
        typeof el.props === "object" &&
        el.props !== null &&
        "isPreprod" in el.props,
    );
    expect(headers).toHaveLength(1);
    expect(headers[0]?.props.isPreprod).toBe(false);

    const appContent = collectElements(
      children,
      (el) => el.props?.["data-app-content"] === true,
    )[0];
    const appMain = collectElements(
      children,
      (el) => el.props?.["data-app-main"] === true,
    )[0];
    expect(String(appContent?.props.className)).not.toContain(
      "--app-strip-height:2.5rem",
    );
    expect(String(appContent?.props.className)).toContain(
      "md:pt-[calc(4rem+var(--app-strip-height,0px))]",
    );
    expect(String(appMain?.props.className)).toContain(
      "pt-[calc(5rem+var(--app-strip-height,0px)+env(safe-area-inset-top))]",
    );
    expect(String(appMain?.props.className)).toContain(
      "md:min-h-[calc(100dvh-4rem-var(--app-strip-height,0px)-env(safe-area-inset-top))]",
    );
    expect(String(appMain?.props.className)).toContain(
      "md:max-h-[calc(100dvh-4rem-var(--app-strip-height,0px)-env(safe-area-inset-top))]",
    );
    expect(setNetworkActionMock).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(document.cookie).toBe(initialCookie);
  });

  it("mounts the synchronizer for an eligible Workspace with an unchanged Mainnet choice", async () => {
    canUsePreprod = true;
    document.cookie = "sokosumi_network=; path=/; max-age=0";
    getRequestNetworkMock.mockResolvedValue({
      network: "mainnet",
      workspaceId: null,
    });
    const request = vi.fn();
    const reload = vi.fn();
    vi.stubGlobal("fetch", request);
    vi.stubGlobal("location", { ...window.location, reload });
    const storage = vi.fn(() => {
      throw new Error("storage is outside Network synchronization");
    });
    vi.spyOn(window, "sessionStorage", "get").mockImplementation(storage);
    vi.spyOn(window, "localStorage", "get").mockImplementation(storage);
    const writes = vi.spyOn(document, "cookie", "set");
    const { children, NetworkSync } = await renderFrame();
    const sync = children.find(
      (child) => (child as ReactElement | null)?.type === NetworkSync,
    ) as ReactElement;
    expect(sync).toBeTruthy();
    render(sync);
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("pageshow"));
    document.dispatchEvent(new Event("visibilitychange"));
    expect(request).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
    expect(writes).not.toHaveBeenCalled();
    expect(storage).not.toHaveBeenCalled();
  });

  it.each([
    "",
    "sokosumi_network=",
    "sokosumi_network=%",
    `sokosumi_network=preprod%3A${WORKSPACE_A}`,
  ])(
    "hands the received cookie choice to the synchronizer for %j",
    async (cookie) => {
      canUsePreprod = true;
      cookieHeader = cookie;
      getRequestNetworkMock.mockResolvedValue({
        network: "mainnet",
        workspaceId: null,
      });
      const { children, NetworkSync } = await renderFrame();
      const sync = children.find(
        (child) => (child as ReactElement | null)?.type === NetworkSync,
      ) as ReactElement<{ receivedWorkspaceId: string | null }>;
      expect(sync.props.receivedWorkspaceId).toBe(
        cookie.includes("preprod%3A") ? WORKSPACE_A : null,
      );
    },
  );

  it("renders the hydrator ahead of the chrome and enables the Preprod strip and offsets for a Preprod decision", async () => {
    canUsePreprod = true;
    cookieHeader = `sokosumi_network=preprod%3A${WORKSPACE_A}`;
    getRequestNetworkMock.mockResolvedValue({
      network: "preprod",
      workspaceId: WORKSPACE_A,
    });

    const {
      children,
      network,
      CoreNetworkHydrator,
      NetworkSync,
      NetworkSwitchPrompt,
    } = await renderFrame();
    expect(network).toBe("preprod");
    const hydrators = children.filter(
      (child) => (child as ReactElement | null)?.type === CoreNetworkHydrator,
    ) as ReactElement<{ workspaceId: string }>[];

    expect(hydrators).toHaveLength(1);
    expect(hydrators[0]?.props.workspaceId).toBe(WORKSPACE_A);
    expect(
      children.filter(
        (child) => (child as ReactElement | null)?.type === NetworkSync,
      ),
    ).toHaveLength(1);
    expect(
      collectElements(children, (el) => el.type === NetworkSwitchPrompt),
    ).toHaveLength(1);
    expect(children.indexOf(hydrators[0] as ReactNode)).toBeLessThan(
      children.length - 1,
    );

    const headers = collectElements(
      children,
      (el) =>
        typeof el.props === "object" &&
        el.props !== null &&
        "isPreprod" in el.props,
    );
    expect(headers).toHaveLength(1);
    expect(headers[0]?.props.isPreprod).toBe(true);

    const appContent = collectElements(
      children,
      (el) => el.props?.["data-app-content"] === true,
    )[0];
    const appMain = collectElements(
      children,
      (el) => el.props?.["data-app-main"] === true,
    )[0];
    expect(appContent?.props.style).toEqual({ "--app-strip-height": "2.5rem" });
    expect(String(appContent?.props.className)).toContain(
      "md:pt-[calc(4rem+var(--app-strip-height,0px))]",
    );
    expect(String(appMain?.props.className)).toContain(
      "pt-[calc(5rem+var(--app-strip-height,0px)+env(safe-area-inset-top))]",
    );
    expect(String(appMain?.props.className)).toContain(
      "md:min-h-[calc(100dvh-4rem-var(--app-strip-height,0px)-env(safe-area-inset-top))]",
    );
    expect(String(appMain?.props.className)).toContain(
      "md:max-h-[calc(100dvh-4rem-var(--app-strip-height,0px)-env(safe-area-inset-top))]",
    );
  });
});
