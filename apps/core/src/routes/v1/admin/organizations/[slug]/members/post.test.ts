import { createMiddleware } from "hono/factory";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { errorHandler } from "@/helpers/error-handler";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import type { AuthenticationContext } from "@/middleware/auth";
import { requireAdminAuthContext } from "@/middleware/auth";

import mountAddAdminOrganizationMember from "./post";

const {
  organizationFindUniqueMock,
  userFindUniqueMock,
  memberFindUniqueMock,
  createMemberMock,
  getMembersWithUserAndLastSeenMock,
  upgradeGuestChatRoomMembershipsToMemberMock,
  resolveActiveSubscriptionByReferenceIdMock,
  getLatestSubscriptionByReferenceIdMock,
  transactionMock,
  authContextState,
} = vi.hoisted(() => ({
  authContextState: {
    current: {
      actor: "user",
      userId: "user_admin",
      organizationId: null,
      role: "admin",
    } as AuthenticationContext,
  },
  organizationFindUniqueMock: vi.fn(),
  userFindUniqueMock: vi.fn(),
  memberFindUniqueMock: vi.fn(),
  createMemberMock: vi.fn(),
  getMembersWithUserAndLastSeenMock: vi.fn(),
  upgradeGuestChatRoomMembershipsToMemberMock: vi.fn(),
  resolveActiveSubscriptionByReferenceIdMock: vi.fn(),
  getLatestSubscriptionByReferenceIdMock: vi.fn(),
  transactionMock: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    $transaction: (callback: (tx: unknown) => unknown) =>
      transactionMock(callback),
    organization: {
      findUnique: (...args: unknown[]) => organizationFindUniqueMock(...args),
    },
    user: {
      findUnique: (...args: unknown[]) => userFindUniqueMock(...args),
    },
    member: {
      findUnique: (...args: unknown[]) => memberFindUniqueMock(...args),
    },
  },
}));

vi.mock("@sokosumi/database/repositories", () => ({
  creditBucketRepository: {},
  organizationRepository: {},
  memberRepository: {
    getMembersWithUserAndLastSeen: (...args: unknown[]) =>
      getMembersWithUserAndLastSeenMock(...args),
  },
  subscriptionRepository: {
    resolveActiveSubscriptionByReferenceId: (...args: unknown[]) =>
      resolveActiveSubscriptionByReferenceIdMock(...args),
    getLatestSubscriptionByReferenceId: (...args: unknown[]) =>
      getLatestSubscriptionByReferenceIdMock(...args),
  },
}));

vi.mock("@/helpers/chat-room-guest-upgrade", () => ({
  upgradeGuestChatRoomMembershipsToMember: (...args: unknown[]) =>
    upgradeGuestChatRoomMembershipsToMemberMock(...args),
}));

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  return {
    ...actual,
    authMiddleware: async (
      c: {
        json: (body: unknown, status: number) => unknown;
        set: (key: string, value: unknown) => void;
      },
      next: () => Promise<unknown>,
    ) => {
      c.set("isAuthenticated", true);
      c.set("authContext", authContextState.current);
      return await next();
    },
  };
});

function createApp() {
  const app = new OpenAPIHonoWithAuth();

  app.use(
    "*",
    createMiddleware(async (c, next) => {
      requireAdminAuthContext(c.var.authContext);
      await next();
    }),
  );

  app.onError(errorHandler);
  mountAddAdminOrganizationMember(app);

  return app;
}

const ADMIN = authContextState.current;
const ORG = { id: "org_1", slug: "acme" };
const MEMBER = {
  id: "mem_1",
  organizationId: "org_1",
  role: "member",
  seatAssignedAt: null,
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  userId: "user_target",
  lastSeenAt: null,
  user: {
    id: "user_target",
    name: "Target",
    email: "target@example.com",
  },
};

async function post(role = "member") {
  const app = createApp();
  return app.request("http://localhost/acme/members", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ userId: "user_target", role }),
  });
}

describe("POST /admin/organizations/{slug}/members", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authContextState.current = ADMIN;
    transactionMock.mockImplementation(async (callback) =>
      callback({
        member: { create: createMemberMock },
      }),
    );
    organizationFindUniqueMock.mockResolvedValue(ORG);
    userFindUniqueMock.mockResolvedValue({ id: "user_target" });
    memberFindUniqueMock.mockResolvedValue(null);
    createMemberMock.mockResolvedValue({ id: "mem_1" });
    upgradeGuestChatRoomMembershipsToMemberMock.mockResolvedValue(0);
    getMembersWithUserAndLastSeenMock.mockResolvedValue([MEMBER]);
    resolveActiveSubscriptionByReferenceIdMock.mockResolvedValue({
      plan: "starter",
      status: "active",
    });
    getLatestSubscriptionByReferenceIdMock.mockResolvedValue(null);
  });

  it("creates the membership", async () => {
    const response = await post();

    expect(response.status).toBe(201);
    expect(createMemberMock).toHaveBeenCalledWith({
      data: {
        user: { connect: { id: "user_target" } },
        organization: { connect: { id: "org_1" } },
        role: "member",
      },
    });
  });

  it("returns the member with org subscription and no credits field", async () => {
    const response = await post();

    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.data).not.toHaveProperty("credits");
    expect(body.data.subscriptionPlan).toBe("starter");
    expect(body.data.subscriptionStatus).toBe("active");
  });

  it.each(["api_key", "oauth"] as const)(
    "adds only a plain member with an admin's %s credential",
    async (authenticationMethod) => {
      authContextState.current = {
        ...ADMIN,
        authenticationMethod,
      } as AuthenticationContext;

      for (const role of ["admin", "owner"]) {
        expect((await post(role)).status, role).toBe(403);
      }
      expect(createMemberMock).not.toHaveBeenCalled();
      expect((await post("member")).status).toBe(201);
    },
  );

  it("adds an owner from a browser session", async () => {
    authContextState.current = {
      ...ADMIN,
      authenticationMethod: "session",
    } as AuthenticationContext;

    expect((await post("owner")).status).toBe(201);
    expect(createMemberMock).toHaveBeenCalledWith({
      data: expect.objectContaining({ role: "owner" }),
    });
  });
});
