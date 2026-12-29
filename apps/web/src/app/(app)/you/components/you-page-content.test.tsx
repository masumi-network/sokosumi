import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  getRequestNetworkMock,
  getCachedMyCreditsMock,
  getChromeMock,
  getSessionMock,
  navigationMock,
  youClientSpy,
} = vi.hoisted(() => ({
  getRequestNetworkMock: vi.fn(),
  getCachedMyCreditsMock: vi.fn(),
  getChromeMock: vi.fn(),
  getSessionMock: vi.fn(),
  navigationMock: vi.fn(),
  youClientSpy: vi.fn(),
}));

function session(activeOrganizationId: string | null) {
  return {
    user: {
      id: "user_1",
      name: "Ada",
      email: "ada@example.com",
      emailVerified: true,
      image: null,
      role: "user",
    },
    session: { activeOrganizationId },
  };
}

vi.mock("next-intl/server", () => ({
  getTranslations: vi.fn(async () => (key: string) => key),
}));

vi.mock("@/config/env.public", () => ({
  getEnvPublicConfig: () => ({
    NEXT_PUBLIC_CREDITS_BUY_BUTTON_THRESHOLD: 100,
    NEXT_PUBLIC_NETWORK: "Mainnet",
  }),
}));

vi.mock("@/lib/auth/auth.server", () => ({
  getSession: getSessionMock,
}));

vi.mock("@/lib/network/request-network.server", () => ({
  getRequestNetwork: getRequestNetworkMock,
}));

vi.mock("@/app/components/private-sidebar-cache", () => ({
  getCachedMyCredits: getCachedMyCreditsMock,
  getPrivateCachedChatListChrome: getChromeMock,
}));

vi.mock("@/app/developer/get-developer-vendor-admin-access", () => ({
  getDeveloperVendorAdminAccess: vi.fn(async () => ({ showVendors: false })),
}));

vi.mock("@/lib/newsletter-access.server", () => ({
  isNewsletterEnabled: vi.fn(async () => false),
}));

vi.mock("@/lib/services/mailbox.service", () => ({
  mailboxService: { navigation: navigationMock },
}));

vi.mock("@/lib/utils/plan-label", () => ({
  resolvePlanName: vi.fn(async (plan: string | null) => plan),
}));

vi.mock("./you-page.client", () => ({
  YouPageClient: (props: Record<string, unknown>) => {
    youClientSpy(props);
    return null;
  },
}));

import { YouPageContent } from "./you-page-content";

describe("YouPageContent", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getSessionMock.mockResolvedValue(session(null));
    getChromeMock.mockResolvedValue({ members: [] });
    navigationMock.mockResolvedValue({ openable: [], manages: false });
    getCachedMyCreditsMock.mockResolvedValue({
      data: {
        scope: "user",
        spendable: 500,
        extra: { credits: { remaining: 500 } },
        subscription: { plan: "pro", credits: null, periodEnd: null },
      },
      meta: { timestamp: "2026-01-01T00:00:00.000Z" },
    });
  });

  it("loads credits on Mainnet and omits them on Preprod", async () => {
    getRequestNetworkMock.mockResolvedValueOnce({
      network: "mainnet",
      workspaceId: null,
    });
    render(await YouPageContent());
    expect(getCachedMyCreditsMock).toHaveBeenCalled();
    expect(youClientSpy).toHaveBeenCalledWith(
      expect.objectContaining({ totalCredits: 500, extraCredits: 500 }),
    );

    vi.clearAllMocks();
    getRequestNetworkMock.mockResolvedValueOnce({
      network: "preprod",
      workspaceId: "ws-1",
    });
    render(await YouPageContent());
    expect(getCachedMyCreditsMock).not.toHaveBeenCalled();
    expect(youClientSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        totalCredits: null,
        extraCredits: null,
        creditUsage: null,
      }),
    );
  });

  it.each([
    ["owner", true],
    ["admin", true],
    ["member", false],
  ])("lets a workspace's %s manage Company: %s", async (role, expected) => {
    const mailboxes = { openable: [], manages: true };
    getRequestNetworkMock.mockResolvedValue({
      network: "mainnet",
      workspaceId: null,
    });
    getSessionMock.mockResolvedValue(session("org-1"));
    navigationMock.mockResolvedValue(mailboxes);
    getChromeMock.mockResolvedValue({
      members: [
        { organizationId: "org-2", role: "owner" },
        { organizationId: "org-1", role },
      ],
    });

    render(await YouPageContent());

    expect(youClientSpy).toHaveBeenCalledWith(
      expect.objectContaining({ companyManage: expected, mailboxes }),
    );
  });
});
