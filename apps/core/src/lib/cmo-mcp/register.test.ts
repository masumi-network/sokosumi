import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  userFindUnique: vi.fn(),
  userCreate: vi.fn(),
  userDelete: vi.fn(),
  memberFindMany: vi.fn(),
  organizationDelete: vi.fn(),
  projectDelete: vi.fn(),
  sokoBotFindFirst: vi.fn(),
  chatRoomDelete: vi.fn(),
  apikeyCreate: vi.fn(),
  getCmoCatalog: vi.fn(),
  provisionPendingCmoProject: vi.fn(),
  startCmoPlanCheckout: vi.fn(),
  incrementRedisRateLimit: vi.fn(),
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
    project: { delete: mocks.projectDelete },
    sokoBot: { findFirst: mocks.sokoBotFindFirst },
    chatRoom: { delete: mocks.chatRoomDelete },
    apikey: { create: mocks.apikeyCreate },
  },
}));
vi.mock("@/services/cmo-catalog.service", () => ({
  getCmoCatalog: mocks.getCmoCatalog,
}));
vi.mock("@/services/cmo-hiring.service", () => ({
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
import { CmoMcpRegisterError, registerCusoForAgent } from "./register";
import {
  CMO_AGENT_TOKEN_PREFIX,
  CMO_MCP_API_KEY_CONFIG_ID,
} from "./token-prefix";

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";

describe("Polar-first cuso_register", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetCmoMcpRateLimitForTests();
    mocks.incrementRedisRateLimit.mockResolvedValue(undefined);
    mocks.userFindUnique.mockResolvedValue(null);
    mocks.userCreate.mockResolvedValue({ id: "user-new-1" });
    mocks.memberFindMany.mockResolvedValue([]);
    mocks.sokoBotFindFirst.mockResolvedValue(null);
    mocks.chatRoomDelete.mockResolvedValue(undefined);
    mocks.projectDelete.mockResolvedValue(undefined);
    mocks.organizationDelete.mockResolvedValue(undefined);
    mocks.userDelete.mockResolvedValue(undefined);
    mocks.apikeyCreate.mockResolvedValue({ id: "key-1" });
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
      projectId: PROJECT_ID,
      sokoBotId: "bot-1",
      workspaceId: "ws-1",
      businessName: "acme.io",
      websiteUrl: "https://acme.io/",
      createdAt: new Date(),
      brandBrain: null,
      brandBrainUpdatedAt: null,
      brandBrainConfirmedAt: null,
    });
    mocks.startCmoPlanCheckout.mockResolvedValue({
      url: "https://checkout.polar.sh/cs_test_123",
    });
  });

  it("provisions a PAUSED project without LLM burn, hashes the cmo_agent_ token at rest, and returns a Polar checkout URL", async () => {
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
    expect(result.projectId).toBe(PROJECT_ID);
    expect(result.checkoutUrl).toBe("https://checkout.polar.sh/cs_test_123");
    expect(result.status).toBe("awaiting_subscription");
    expect(result.instructions).not.toMatch(/sokosumi/i);

    expect(mocks.provisionPendingCmoProject).toHaveBeenCalledWith({
      userId: "user-new-1",
      websiteUrl: "https://acme.io/",
      timeZone: "Europe/Berlin",
    });
    expect(mocks.startCmoPlanCheckout).toHaveBeenCalledWith({
      userId: "user-new-1",
      projectId: PROJECT_ID,
      interval: "month",
      tier: "growth",
      returnUrl: `https://mcp.cmo.xyz/callbacks/polar-done?projectId=${PROJECT_ID}`,
      backUrl: `https://mcp.cmo.xyz/callbacks/polar-done?projectId=${PROJECT_ID}&cancelled=1`,
    });

    expect(mocks.apikeyCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        configId: CMO_MCP_API_KEY_CONFIG_ID,
        prefix: CMO_AGENT_TOKEN_PREFIX,
        key: hashCmoAgentToken(result.agentToken),
        referenceId: "user-new-1",
        enabled: true,
        permissions: "cmo:mcp",
        metadata: JSON.stringify({
          projectId: PROJECT_ID,
          scope: "cmo:mcp",
          source: "cmo_mcp_register",
        }),
      }),
      select: { id: true },
    });
  });

  it("refuses registration for an existing user email to prevent account takeover", async () => {
    mocks.userFindUnique.mockResolvedValue({ id: "existing-user-1" });

    await expect(
      registerCusoForAgent({
        args: { ownerEmail: "existing@acme.io", websiteUrl: "https://acme.io" },
        clientIp: "198.51.100.11",
        requestUrl: "https://mcp.cmo.xyz/",
        hostHeader: "mcp.cmo.xyz",
      }),
    ).rejects.toMatchObject({
      name: "CmoMcpRegisterError",
      code: "account_exists",
    });

    expect(mocks.userCreate).not.toHaveBeenCalled();
    expect(mocks.provisionPendingCmoProject).not.toHaveBeenCalled();
    expect(mocks.apikeyCreate).not.toHaveBeenCalled();
  });

  it("enforces strict IP and email rate limits", async () => {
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
    ).rejects.toMatchObject({
      code: "rate_limited",
    });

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
    ).rejects.toMatchObject({
      code: "rate_limited",
    });
  });

  it("rejects private/localhost URLs and cleans up if checkout creation fails", async () => {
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

    mocks.startCmoPlanCheckout.mockRejectedValueOnce(new Error("Polar down"));
    mocks.memberFindMany.mockResolvedValueOnce([{ organizationId: "org-1" }]);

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

    expect(mocks.apikeyCreate).not.toHaveBeenCalled();
    expect(mocks.projectDelete).toHaveBeenCalledWith({
      where: { id: PROJECT_ID },
    });
    expect(mocks.organizationDelete).toHaveBeenCalledWith({
      where: { id: "org-1" },
    });
    expect(mocks.userDelete).toHaveBeenCalledWith({
      where: { id: "user-new-1" },
    });
  });
});
