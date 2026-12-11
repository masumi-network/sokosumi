import type { SessionUser } from "@sokosumi/utils";
import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { getRequestNetworkMock, getCachedMyCreditsMock, hydratorSpy, chipSpy } =
  vi.hoisted(() => ({
    getRequestNetworkMock: vi.fn(),
    getCachedMyCreditsMock: vi.fn(),
    hydratorSpy: vi.fn(),
    chipSpy: vi.fn(),
  }));

vi.mock("next-intl/server", () => ({
  getTranslations: vi.fn(async () => (key: string) => key),
}));

vi.mock("@/config/env.public", () => ({
  getEnvPublicConfig: () => ({
    NEXT_PUBLIC_CREDITS_BUY_BUTTON_THRESHOLD: 100,
    NEXT_PUBLIC_NETWORK: "Mainnet",
  }),
}));

vi.mock("@/lib/network/request-network.server", () => ({
  getRequestNetwork: getRequestNetworkMock,
}));

vi.mock("./private-sidebar-cache", () => ({
  getCachedMyCredits: getCachedMyCreditsMock,
  getPrivateCachedChatListChrome: vi.fn(async () => ({ members: [] })),
}));

vi.mock("@/app/developer/get-developer-vendor-admin-access", () => ({
  getDeveloperVendorAdminAccess: vi.fn(async () => ({ showVendors: false })),
}));

vi.mock("@/lib/utils/plan-label", () => ({
  resolvePlanName: vi.fn(async (plan: string | null) => plan),
}));

vi.mock("./shell-hydrators.client", () => ({
  AccountNoticeHydrator: (props: { accountNotice: unknown }) => {
    hydratorSpy(props.accountNotice);
    return null;
  },
}));

vi.mock(
  "@/app/components/sidebar/components/sidebar-account-chip.client",
  () => ({
    SidebarAccountChip: (props: Record<string, unknown>) => {
      chipSpy(props);
      return null;
    },
  }),
);

import SidebarDeferredAccount from "./sidebar-deferred-account";

const sessionUser: SessionUser = {
  id: "user_1",
  name: "Ada",
  email: "ada@example.com",
  emailVerified: true,
  image: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  termsAccepted: true,
  marketingOptIn: false,
};

describe("SidebarDeferredAccount", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getCachedMyCreditsMock.mockResolvedValue({
      data: {
        scope: "user",
        spendable: 10,
        extra: { credits: { remaining: 10 } },
        subscription: { plan: "free", credits: null, periodEnd: null },
      },
      meta: { timestamp: "2026-01-01T00:00:00.000Z" },
    });
  });

  it("reads credits and emits low-credits notice on Mainnet", async () => {
    getRequestNetworkMock.mockResolvedValue({
      network: "mainnet",
      workspaceId: null,
    });

    render(
      await SidebarDeferredAccount({
        sessionUser,
        activeOrganizationId: null,
        adminMenuEnabled: false,
      }),
    );

    expect(getCachedMyCreditsMock).toHaveBeenCalled();
    expect(hydratorSpy).toHaveBeenCalledWith(
      expect.objectContaining({ type: "lowCredits" }),
    );
    expect(chipSpy).toHaveBeenCalledWith(
      expect.objectContaining({ totalCredits: 10 }),
    );
  });

  it("skips credits read and suppresses low-credits notice on Preprod while preserving email verification", async () => {
    getRequestNetworkMock.mockResolvedValue({
      network: "preprod",
      workspaceId: "ws-1",
    });

    render(
      await SidebarDeferredAccount({
        sessionUser,
        activeOrganizationId: null,
        adminMenuEnabled: false,
      }),
    );

    expect(getCachedMyCreditsMock).not.toHaveBeenCalled();
    expect(hydratorSpy).toHaveBeenCalledWith(null);
    expect(chipSpy).toHaveBeenCalledWith(
      expect.objectContaining({ totalCredits: null }),
    );

    hydratorSpy.mockClear();
    render(
      await SidebarDeferredAccount({
        sessionUser: { ...sessionUser, emailVerified: false },
        activeOrganizationId: null,
        adminMenuEnabled: false,
      }),
    );
    expect(hydratorSpy).toHaveBeenCalledWith(
      expect.objectContaining({ type: "emailVerification" }),
    );
  });
});
