import { beforeEach, describe, expect, it, vi } from "vitest";

import { OpenAPIHonoWithAuth } from "@/lib/hono";

import mountPutTaskShareById from "./put";

const {
  authContextState,
  requireMutableTaskWriteAccessMock,
  publicShareUpsertMock,
  networkUsesSharedSchemaMock,
} = vi.hoisted(() => ({
  authContextState: {
    current: {
      actor: "user",
      userId: "user_123",
      organizationId: "org_123",
      role: "user",
    } as
      | {
          actor: "user";
          userId: string;
          organizationId: string | null;
          role: string;
        }
      | {
          actor: "coworker";
          coworkerId: string;
          vendorId: string;
          context: { userId: string; organizationId: string | null };
        }
      | null,
  },
  requireMutableTaskWriteAccessMock: vi.fn(),
  publicShareUpsertMock: vi.fn(),
  networkUsesSharedSchemaMock: vi.fn(() => true),
}));

vi.mock("@/lib/db/network-scope", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/db/network-scope")>();
  return {
    ...actual,
    networkUsesSharedSchema: networkUsesSharedSchemaMock,
  };
});

vi.mock("@/helpers/access-control", () => ({
  requireMutableTaskWriteAccess: (...args: unknown[]) =>
    requireMutableTaskWriteAccessMock(...args),
}));

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  return {
    ...actual,
    authMiddleware: async (
      c: {
        json: (body: unknown, status: number) => unknown;
        req: { path: string; method: string };
        set: (key: string, value: unknown) => void;
      },
      next: () => Promise<unknown>,
    ) => {
      if (!authContextState.current) {
        return c.json(
          {
            error: "Unauthorized",
            message: "Unauthorized",
            meta: {
              timestamp: new Date().toISOString(),
              requestId: "req_123",
              path: c.req.path,
              method: c.req.method,
            },
          },
          401,
        );
      }

      c.set("isAuthenticated", true);
      c.set("authContext", authContextState.current);
      return await next();
    },
  };
});

vi.mock("@/lib/db/prisma", async () => ({
  default: {
    member: {
      findUnique: (await import("@/test-fixtures/organization-membership"))
        .stubMemberFindUnique,
    },
    publicShare: {
      upsert: (...args: unknown[]) => publicShareUpsertMock(...args),
    },
  },
}));

function createApp() {
  const app = new OpenAPIHonoWithAuth();
  mountPutTaskShareById(app);
  return app;
}

describe("PUT /tasks/{id}/share", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    networkUsesSharedSchemaMock.mockReturnValue(true);
    authContextState.current = {
      actor: "user",
      userId: "user_123",
      organizationId: "org_123",
      role: "user",
    };
    requireMutableTaskWriteAccessMock.mockResolvedValue({
      id: "tsk_123",
      ownerId: "user_123",
      pendingVendorGrantId: null,
    });
    publicShareUpsertMock.mockResolvedValue({
      id: "share_123",
      taskId: "tsk_123",
      token: "public-share-token",
      allowSearchIndexing: true,
      createdAt: new Date("2026-03-30T10:00:00.000Z"),
      updatedAt: new Date("2026-03-30T10:00:00.000Z"),
    });
  });

  it("creates a share for an owned task", async () => {
    const app = createApp();

    const response = await app.request("http://localhost/tsk_123/share", {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        allowSearchIndexing: true,
      }),
    });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(publicShareUpsertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { taskId: "tsk_123" },
        update: { allowSearchIndexing: true },
      }),
    );
    expect(body.data).toMatchObject({
      id: "share_123",
      taskId: "tsk_123",
      token: "public-share-token",
      allowSearchIndexing: true,
    });
  });

  it("rejects creating a public share for a private task", async () => {
    requireMutableTaskWriteAccessMock.mockResolvedValue({
      id: "tsk_123",
      ownerId: "user_123",
      pendingVendorGrantId: null,
      visibility: "PRIVATE",
    });
    const app = createApp();

    const response = await app.request("http://localhost/tsk_123/share", {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        allowSearchIndexing: true,
      }),
    });

    expect(response.status).toBe(400);
    expect(publicShareUpsertMock).not.toHaveBeenCalled();
  });

  it("returns 401 for unauthenticated requests", async () => {
    authContextState.current = null;
    const app = createApp();

    const response = await app.request("http://localhost/tsk_123/share", {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        allowSearchIndexing: true,
      }),
    });

    expect(response.status).toBe(401);
    expect(publicShareUpsertMock).not.toHaveBeenCalled();
  });

  it("returns 404 when the task is not owned by the caller", async () => {
    const { notFound } = await import("@/helpers/error");
    requireMutableTaskWriteAccessMock.mockRejectedValue(
      notFound("Task not found"),
    );
    const app = createApp();

    const response = await app.request("http://localhost/tsk_123/share", {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        allowSearchIndexing: true,
      }),
    });

    expect(response.status).toBe(404);
    expect(publicShareUpsertMock).not.toHaveBeenCalled();
  });

  it("returns 404 when the task does not exist", async () => {
    const { notFound } = await import("@/helpers/error");
    requireMutableTaskWriteAccessMock.mockRejectedValue(
      notFound("Task not found"),
    );
    const app = createApp();

    const response = await app.request("http://localhost/tsk_123/share", {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        allowSearchIndexing: true,
      }),
    });

    expect(response.status).toBe(404);
    expect(publicShareUpsertMock).not.toHaveBeenCalled();
  });

  it("returns 403 for coworker context even when X-Context-User-Id matches owner", async () => {
    authContextState.current = {
      actor: "coworker",
      coworkerId: "cow_123",
      vendorId: "01960001-0001-7001-8001-000000000001",
      context: { userId: "user_123", organizationId: "org_123" },
    };
    const app = createApp();

    const response = await app.request("http://localhost/tsk_123/share", {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        allowSearchIndexing: true,
      }),
    });

    expect(response.status).toBe(403);
    expect(requireMutableTaskWriteAccessMock).not.toHaveBeenCalled();
    expect(publicShareUpsertMock).not.toHaveBeenCalled();
  });

  it("omits cross-schema includes on the split layout", async () => {
    networkUsesSharedSchemaMock.mockReturnValueOnce(false);
    const app = createApp();

    const response = await app.request("http://localhost/tsk_123/share", {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        allowSearchIndexing: true,
      }),
    });

    expect(response.status).toBe(200);
    expect(publicShareUpsertMock).toHaveBeenCalledWith({
      where: { taskId: "tsk_123" },
      create: {
        task: { connect: { id: "tsk_123" } },
        allowSearchIndexing: true,
        token: expect.any(String),
      },
      update: {
        allowSearchIndexing: true,
      },
    });
  });
});
