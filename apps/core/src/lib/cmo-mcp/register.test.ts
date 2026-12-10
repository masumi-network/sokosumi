import { beforeEach, describe, expect, it, vi } from "vitest";
import { expectCoreLog } from "@/test/core-log";

const mocks = vi.hoisted(() => ({
  userFindUnique: vi.fn(),
  userCreate: vi.fn(),
  userDelete: vi.fn(),
  memberFindMany: vi.fn(),
  organizationDelete: vi.fn(),
  projectFindUnique: vi.fn(),
  projectDelete: vi.fn(),
  polarSubscriptionFindFirst: vi.fn(),
  sokoBotFindFirst: vi.fn(),
  chatRoomDelete: vi.fn(),
  apikeyCreate: vi.fn(),
  apikeyFindMany: vi.fn(),
  apikeyDelete: vi.fn(),
  cmoPaidFor: vi.fn(),
  getCmoCatalog: vi.fn(),
  mayHireCusoEmail: vi.fn(),
  provisionPendingCmoProject: vi.fn(),
  startCmoPlanCheckout: vi.fn(),
  incrementRedisRateLimit: vi.fn(),
  isProductionEnvironment: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    user: {
      findUnique: mocks.userFindUnique,
      create: mocks.userCreate,
      delete: mocks.userDelete,
    },
    member: { findMany: mocks.memberFindMany },
    organization: { delete: mocks.organizationDelete },
    project: {
      findUnique: mocks.projectFindUnique,
      delete: mocks.projectDelete,
    },
    polarSubscription: { findFirst: mocks.polarSubscriptionFindFirst },
    sokoBot: { findFirst: mocks.sokoBotFindFirst },
    chatRoom: { delete: mocks.chatRoomDelete },
    apikey: {
      create: mocks.apikeyCreate,
      findMany: mocks.apikeyFindMany,
      delete: mocks.apikeyDelete,
    },
  },
}));
vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return {
    ...actual,
    isProductionEnvironment: mocks.isProductionEnvironment,
  };
});
vi.mock("@/services/cmo-billing.service", () => ({
  cmoPaidFor: mocks.cmoPaidFor,
}));
vi.mock("@/services/cmo-catalog.service", () => ({
  getCmoCatalog: mocks.getCmoCatalog,
}));
vi.mock("@/services/cmo-hiring.service", () => ({
  mayHireCusoEmail: mocks.mayHireCusoEmail,
  provisionPendingCmoProject: mocks.provisionPendingCmoProject,
}));
vi.mock("@/services/cmo-checkout.service", () => ({
  startCmoPlanCheckout: mocks.startCmoPlanCheckout,
}));
vi.mock("@/lib/redis-rate-limit", () => ({
  incrementRedisRateLimit: mocks.incrementRedisRateLimit,
}));

import { hashCmoAgentToken } from "./auth";
import { resetCmoMcpRateLimitForTests } from "./rate-limit";
import {
  CmoMcpRegisterError,
  cusoRegisterInputSchema,
  normalizeCmoWebsiteUrl,
  registerCusoForAgent,
} from "./register";
import {
  CMO_AGENT_TOKEN_PREFIX,
  CMO_MCP_API_KEY_CONFIG_ID,
} from "./token-prefix";

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const ORG_ID = "org-created-1";
const ROOM_ID = "room-created-1";

describe("Polar-first cuso_register", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetCmoMcpRateLimitForTests();
    mocks.isProductionEnvironment.mockReturnValue(false);
    mocks.incrementRedisRateLimit.mockResolvedValue(undefined);
    mocks.mayHireCusoEmail.mockResolvedValue(true);
    mocks.userFindUnique.mockResolvedValue(null);
    mocks.userCreate.mockResolvedValue({ id: "user-new-1" });
    mocks.memberFindMany.mockResolvedValue([]);
    mocks.projectFindUnique.mockResolvedValue(null);
    mocks.polarSubscriptionFindFirst.mockResolvedValue(null);
    mocks.cmoPaidFor.mockResolvedValue({
      subscribed: false,
      tier: null,
      testerCreditsLeft: false,
    });
    mocks.sokoBotFindFirst.mockResolvedValue(null);
    mocks.chatRoomDelete.mockResolvedValue(undefined);
    mocks.projectDelete.mockResolvedValue(undefined);
    mocks.organizationDelete.mockResolvedValue(undefined);
    mocks.userDelete.mockResolvedValue(undefined);
    mocks.apikeyCreate.mockResolvedValue({ id: "key-1" });
    mocks.apikeyFindMany.mockResolvedValue([]);
    mocks.apikeyDelete.mockResolvedValue(undefined);
    mocks.getCmoCatalog.mockResolvedValue({
      plans: [
        {
          tier: "starter",
          name: "Starter",
          interval: "month",
          credits: 5000,
          priceAmount: 9900,
          currency: "usd",
          productId: "prod-starter",
        },
        {
          tier: "growth",
          name: "Growth",
          interval: "month",
          credits: 15000,
          priceAmount: 29900,
          currency: "usd",
          productId: "prod-growth",
        },
      ],
      topUps: [],
    });
    mocks.provisionPendingCmoProject.mockResolvedValue({
      cuso: {
        projectId: PROJECT_ID,
        sokoBotId: "bot-1",
        workspaceId: "ws-1",
        businessName: "acme.io",
        websiteUrl: "https://acme.io/",
        createdAt: new Date(),
        brandBrain: null,
        brandBrainUpdatedAt: null,
        brandBrainConfirmedAt: null,
      },
      organizationId: ORG_ID,
      workspaceId: "ws-1",
      projectId: PROJECT_ID,
      sharedRoomId: ROOM_ID,
      sokoBotId: "bot-1",
    });
    mocks.startCmoPlanCheckout.mockResolvedValue({
      url: "https://checkout.polar.sh/cs_test_123",
    });
  });

  it("provisions a PAUSED project with termsAccepted=false and short-lived pending_payment cmo_agent_ token", async () => {
    const result = await registerCusoForAgent({
      args: {
        ownerEmail: "Founder@Acme.io",
        websiteUrl: "acme.io",
        planTier: "growth",
        billingInterval: "month",
        timeZone: "Europe/Berlin",
      },
      clientIp: "198.51.100.10",
      requestUrl: "https://mcp.cmo.xyz/",
      hostHeader: "mcp.cmo.xyz",
    });

    expect(result.agentToken.startsWith(CMO_AGENT_TOKEN_PREFIX)).toBe(true);
    expect(result.tokenStatus).toBe("pending_payment");
    expect(Date.parse(result.tokenExpiresAt)).toBeGreaterThan(Date.now());
    expect(result.projectId).toBe(PROJECT_ID);
    expect(result.checkoutUrl).toBe("https://checkout.polar.sh/cs_test_123");
    expect(result.status).toBe("awaiting_subscription");
    expect(result.availablePlans).toEqual([
      {
        tier: "starter",
        name: "Starter",
        interval: "month",
        credits: 5000,
        priceAmount: 9900,
        currency: "usd",
      },
      {
        tier: "growth",
        name: "Growth",
        interval: "month",
        credits: 15000,
        priceAmount: 29900,
        currency: "usd",
      },
    ]);
    expect(result.instructions).not.toMatch(/sokosumi/i);

    for (const [key, field] of Object.entries(cusoRegisterInputSchema.shape)) {
      expect(
        field.description,
        `cusoRegisterInputSchema.${key} should have a description`,
      ).toBeTruthy();
    }

    expect(mocks.userCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        email: "founder@acme.io",
        emailVerified: false,
        termsAccepted: false,
      }),
      select: { id: true },
    });

    expect(mocks.startCmoPlanCheckout).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: PROJECT_ID,
        returnUrl: expect.stringMatching(
          /^https:\/\/mcp\.cmo\.xyz\/callbacks\/polar-done\?state=/,
        ),
        backUrl: expect.stringMatching(
          /^https:\/\/mcp\.cmo\.xyz\/callbacks\/polar-done\?state=.*&cancelled=1$/,
        ),
      }),
    );
    const checkoutCall = mocks.startCmoPlanCheckout.mock.calls[0]?.[0] as {
      returnUrl: string;
      backUrl: string;
    };
    expect(checkoutCall.returnUrl).not.toContain("projectId=");
    expect(checkoutCall.backUrl).not.toContain("projectId=");

    expect(mocks.apikeyCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        configId: CMO_MCP_API_KEY_CONFIG_ID,
        prefix: CMO_AGENT_TOKEN_PREFIX,
        key: hashCmoAgentToken(result.agentToken),
        referenceId: "user-new-1",
        enabled: true,
        expiresAt: expect.any(Date),
        permissions: "cmo:mcp",
        metadata: JSON.stringify({
          projectId: PROJECT_ID,
          scope: "cmo:mcp",
          source: "cmo_mcp_register",
          status: "pending_payment",
        }),
      }),
      select: { id: true },
    });
  });

  it("returns a neutral non-enumerating error for an existing verified account", async () => {
    mocks.userFindUnique
      .mockResolvedValueOnce({ id: "existing-user-1" })
      .mockResolvedValueOnce({
        id: "existing-user-1",
        emailVerified: true,
        termsAccepted: true,
        accounts: [{ id: "acc-1" }],
        sessions: [],
        members: [{ organizationId: "org-existing" }],
      });

    await expect(
      registerCusoForAgent({
        args: { ownerEmail: "existing@acme.io", websiteUrl: "https://acme.io" },
        clientIp: "198.51.100.11",
        requestUrl: "https://mcp.cmo.xyz/",
        hostHeader: "mcp.cmo.xyz",
      }),
    ).rejects.toMatchObject({
      name: "CmoMcpRegisterError",
      code: "registration_unavailable",
    });

    expect(mocks.userCreate).not.toHaveBeenCalled();
    expect(mocks.provisionPendingCmoProject).not.toHaveBeenCalled();
    expect(mocks.apikeyCreate).not.toHaveBeenCalled();
  });

  it("refuses emails not on the CMO hire allowlist or VIP waitlist before creating anything", async () => {
    mocks.mayHireCusoEmail.mockResolvedValueOnce(false);

    await expect(
      registerCusoForAgent({
        args: {
          ownerEmail: "uninvited@stranger.io",
          websiteUrl: "https://stranger.io",
        },
        clientIp: "198.51.100.12",
        requestUrl: "https://mcp.cmo.xyz/",
        hostHeader: "mcp.cmo.xyz",
      }),
    ).rejects.toMatchObject({
      name: "CmoMcpRegisterError",
      code: "invite_required",
    });

    expect(mocks.mayHireCusoEmail).toHaveBeenCalledWith(
      "uninvited@stranger.io",
    );
    expect(mocks.userFindUnique).not.toHaveBeenCalled();
    expect(mocks.userCreate).not.toHaveBeenCalled();
    expect(mocks.provisionPendingCmoProject).not.toHaveBeenCalled();
    expect(mocks.startCmoPlanCheckout).not.toHaveBeenCalled();
    expect(mocks.apikeyCreate).not.toHaveBeenCalled();
  });

  it("reclaims an expired abandoned unpaid pending registration instead of squatting on the email", async () => {
    const expiredProject = "99999999-9999-4999-8999-999999999999";
    mocks.userFindUnique
      .mockResolvedValueOnce({ id: "stale-user-1" })
      .mockResolvedValueOnce({
        id: "stale-user-1",
        emailVerified: false,
        termsAccepted: false,
        accounts: [],
        sessions: [],
        members: [{ organizationId: "stale-org-1" }],
      });
    mocks.apikeyFindMany.mockResolvedValueOnce([
      {
        id: "stale-key-1",
        configId: CMO_MCP_API_KEY_CONFIG_ID,
        expiresAt: new Date(Date.now() - 60_000),
        metadata: JSON.stringify({
          projectId: expiredProject,
          scope: "cmo:mcp",
          source: "cmo_mcp_register",
          status: "pending_payment",
        }),
      },
    ]);
    mocks.projectFindUnique.mockResolvedValueOnce({
      id: expiredProject,
      workspace: { organizationId: "stale-org-1" },
    });
    mocks.sokoBotFindFirst.mockResolvedValueOnce({
      id: "stale-bot-1",
      sharedRoomId: "stale-room-1",
    });

    const result = await registerCusoForAgent({
      args: { ownerEmail: "victim@acme.io", websiteUrl: "https://acme.io" },
      clientIp: "198.51.100.12",
      requestUrl: "https://mcp.cmo.xyz/",
      hostHeader: "mcp.cmo.xyz",
    });

    expect(result.projectId).toBe(PROJECT_ID);
    expect(mocks.apikeyDelete).toHaveBeenCalledWith({
      where: { id: "stale-key-1" },
    });
    expect(mocks.chatRoomDelete).toHaveBeenCalledWith({
      where: { id: "stale-room-1" },
    });
    expect(mocks.projectDelete).toHaveBeenCalledWith({
      where: { id: expiredProject },
    });
    expect(mocks.organizationDelete).toHaveBeenCalledWith({
      where: { id: "stale-org-1" },
    });
    expect(mocks.userDelete).toHaveBeenCalledWith({
      where: { id: "stale-user-1" },
    });
  });

  it("compensates ONLY exact created IDs on checkout failure (never touching unrelated concurrent org memberships)", async () => {
    mocks.startCmoPlanCheckout.mockRejectedValueOnce(new Error("Polar down"));
    // Even if member.findMany would return an unrelated org, rollback must NEVER query it.
    mocks.memberFindMany.mockResolvedValue([
      { organizationId: ORG_ID },
      { organizationId: "org-unrelated-concurrent" },
    ]);

    await expect(
      registerCusoForAgent({
        args: {
          ownerEmail: "rollback@acme.io",
          websiteUrl: "https://acme.io",
        },
        clientIp: "198.51.100.41",
        requestUrl: "https://mcp.cmo.xyz/",
        hostHeader: "mcp.cmo.xyz",
      }),
    ).rejects.toMatchObject({ code: "checkout_unavailable" });

    expect(mocks.memberFindMany).not.toHaveBeenCalled();
    expect(mocks.chatRoomDelete).toHaveBeenCalledWith({
      where: { id: ROOM_ID },
    });
    expect(mocks.projectDelete).toHaveBeenCalledWith({
      where: { id: PROJECT_ID },
    });
    expect(mocks.organizationDelete).toHaveBeenCalledTimes(1);
    expect(mocks.organizationDelete).toHaveBeenCalledWith({
      where: { id: ORG_ID },
    });
    expect(mocks.organizationDelete).not.toHaveBeenCalledWith({
      where: { id: "org-unrelated-concurrent" },
    });
    expect(mocks.userDelete).toHaveBeenCalledWith({
      where: { id: "user-new-1" },
    });
  });

  it("surfaces cleanup_failed instead of swallowing rollback errors", async () => {
    expectCoreLog(
      "warn",
      "Failed to roll back all records from a failed CMO MCP registration",
    );
    mocks.startCmoPlanCheckout.mockRejectedValueOnce(new Error("Polar down"));
    mocks.organizationDelete.mockRejectedValueOnce(
      new Error("connection reset during rollback"),
    );

    await expect(
      registerCusoForAgent({
        args: {
          ownerEmail: "rollback-fail@acme.io",
          websiteUrl: "https://acme.io",
        },
        clientIp: "198.51.100.42",
        requestUrl: "https://mcp.cmo.xyz/",
        hostHeader: "mcp.cmo.xyz",
      }),
    ).rejects.toMatchObject({
      name: "CmoMcpRegisterError",
      code: "cleanup_failed",
    });
  });

  it("fails closed in production when Redis rate limiting is unavailable", async () => {
    mocks.isProductionEnvironment.mockReturnValue(true);
    mocks.incrementRedisRateLimit.mockResolvedValue(undefined);

    await expect(
      registerCusoForAgent({
        args: {
          ownerEmail: "prod@acme.io",
          websiteUrl: "https://acme.io",
        },
        clientIp: "198.51.100.55",
        requestUrl: "https://mcp.cmo.xyz/",
        hostHeader: "mcp.cmo.xyz",
      }),
    ).rejects.toMatchObject({
      name: "CmoMcpRegisterError",
      code: "rate_limit_unavailable",
    });
    expect(mocks.userCreate).not.toHaveBeenCalled();
  });

  it("enforces strict IP and email rate limits and rejects private URLs", async () => {
    await expect(
      registerCusoForAgent({
        args: {
          ownerEmail: "dev@acme.io",
          websiteUrl: "http://127.0.0.1:3000",
        },
        clientIp: "198.51.100.40",
        requestUrl: "https://mcp.cmo.xyz/",
        hostHeader: "mcp.cmo.xyz",
      }),
    ).rejects.toBeInstanceOf(CmoMcpRegisterError);

    for (let i = 0; i < 3; i += 1) {
      await registerCusoForAgent({
        args: {
          ownerEmail: "repeat@acme.io",
          websiteUrl: "https://acme.io",
        },
        clientIp: `198.51.100.${20 + i}`,
        requestUrl: "https://mcp.cmo.xyz/",
        hostHeader: "mcp.cmo.xyz",
      });
    }

    await expect(
      registerCusoForAgent({
        args: {
          ownerEmail: "repeat@acme.io",
          websiteUrl: "https://acme.io",
        },
        clientIp: "198.51.100.99",
        requestUrl: "https://mcp.cmo.xyz/",
        hostHeader: "mcp.cmo.xyz",
      }),
    ).rejects.toMatchObject({ code: "rate_limited" });

    for (let i = 0; i < 5; i += 1) {
      await registerCusoForAgent({
        args: {
          ownerEmail: `user-${i}@acme.io`,
          websiteUrl: "https://acme.io",
        },
        clientIp: "203.0.113.5",
        requestUrl: "https://mcp.cmo.xyz/",
        hostHeader: "mcp.cmo.xyz",
      });
    }

    await expect(
      registerCusoForAgent({
        args: {
          ownerEmail: "user-6@acme.io",
          websiteUrl: "https://acme.io",
        },
        clientIp: "203.0.113.5",
        requestUrl: "https://mcp.cmo.xyz/",
        hostHeader: "mcp.cmo.xyz",
      }),
    ).rejects.toMatchObject({ code: "rate_limited" });
  });

  it.each([
    "http://localhost",
    "http://localhost.",
    "http://sub.localhost",
    "http://sub.localhost.",
    "http://service.local.",
    "http://metadata.internal.",
    "http://router.home.arpa",
    "http://100.64.0.1",
    "http://100.127.255.254",
    "http://169.254.169.254/latest/meta-data",
    "http://127.0.0.1:8080",
    "http://[::1]:3000",
    "http://[::]",
    "http://[::ffff:127.0.0.1]",
    "http://[::ffff:100.64.0.1]",
    "http://[::ffff:169.254.169.254]",
    "http://[fc00::1]",
    "http://[fd12:3456:789a::1]",
    "http://[fe80::1]",
    "https://user:pass@acme.io",
    "https://token@acme.io",
  ])("rejects unsafe or SSRF-prone websiteUrl: %s", (unsafeUrl) => {
    expect(() => normalizeCmoWebsiteUrl(unsafeUrl)).toThrow(
      CmoMcpRegisterError,
    );
  });

  it("normalizes public website URLs and strips URL fragments", () => {
    expect(normalizeCmoWebsiteUrl("acme.io/pricing#plans")).toBe(
      "https://acme.io/pricing",
    );
    expect(normalizeCmoWebsiteUrl("https://www.acme.io/")).toBe(
      "https://www.acme.io/",
    );
  });
});
