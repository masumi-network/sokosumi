import { beforeEach, describe, expect, it, vi } from "vitest";

import { forbidden, notFound } from "@/helpers/error";
import { OpenAPIHonoWithAuth } from "@/lib/hono";

import mountPutJobShareById from "./put";

const {
  authContextState,
  taskFindUniqueMock,
  publicShareUpsertMock,
  requireJobShareCollaborationMock,
  networkUsesSharedSchemaMock,
} = vi.hoisted(() => ({
  authContextState: {
    current: {
      actor: "user",
      userId: "user_123",
      organizationId: "org_123",
      role: "user",
    } as {
      actor: "user";
      userId: string;
      organizationId: string | null;
      role: string;
    } | null,
  },
  taskFindUniqueMock: vi.fn(),
  publicShareUpsertMock: vi.fn(),
  requireJobShareCollaborationMock: vi.fn(),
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

vi.mock("@/helpers/access-control.job-share.js", () => ({
  requireJobShareCollaboration: requireJobShareCollaborationMock,
}));

vi.mock("@/middleware/auth", () => ({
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
  requireUserContext: (authContext: unknown) => {
    const a = authContext as {
      actor: string;
      userId: string;
      organizationId: string | null;
      role: string;
      context?: { userId: string; organizationId: string | null };
    };
    if (a.actor === "user") {
      return {
        source: "session" as const,
        actor: "user",
        userId: a.userId,
        organizationId: a.organizationId,
        role: a.role,
      };
    }
    if (a.actor === "coworker" && a.context) {
      return {
        source: "context" as const,
        userId: a.context.userId,
        organizationId: a.context.organizationId,
      };
    }
    throw new Error("mock requireUserContext: unsupported auth context");
  },
  isUserAuthContext: (authContext: { actor: string }) =>
    authContext.actor === "user",
  isCoworkerAuthContext: (authContext: { actor: string }) =>
    authContext.actor === "coworker",
}));

vi.mock("@/lib/db/prisma", async () => ({
  default: {
    member: {
      findUnique: (await import("@/test-fixtures/organization-membership"))
        .stubMemberFindUnique,
    },
    task: {
      findUnique: (...args: unknown[]) => taskFindUniqueMock(...args),
    },
    publicShare: {
      upsert: (...args: unknown[]) => publicShareUpsertMock(...args),
    },
  },
}));

function createApp() {
  const app = new OpenAPIHonoWithAuth();
  mountPutJobShareById(app);
  return app;
}

describe("PUT /jobs/{id}/share", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    networkUsesSharedSchemaMock.mockReturnValue(true);
    authContextState.current = {
      actor: "user",
      userId: "user_123",
      organizationId: "org_123",
      role: "user",
    };
    requireJobShareCollaborationMock.mockResolvedValue({
      id: "job_123",
      userId: "user_123",
      taskId: null,
    });
    publicShareUpsertMock.mockResolvedValue({
      id: "share_123",
      jobId: "job_123",
      token: "public-share-token",
      allowSearchIndexing: true,
      createdAt: new Date("2026-03-26T10:00:00.000Z"),
      updatedAt: new Date("2026-03-26T10:00:00.000Z"),
    });
  });

  it("creates a share for a job on a public task", async () => {
    requireJobShareCollaborationMock.mockResolvedValue({
      id: "job_123",
      userId: "user_123",
      taskId: "tsk_123",
    });
    taskFindUniqueMock.mockResolvedValue({ visibility: "PUBLIC" });
    const app = createApp();

    const response = await app.request("http://localhost/job_123/share", {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        allowSearchIndexing: true,
      }),
    });

    expect(response.status).toBe(200);
    expect(taskFindUniqueMock).toHaveBeenCalledWith({
      where: { id: "tsk_123" },
      select: { visibility: true },
    });
    expect(publicShareUpsertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { jobId: "job_123" },
        update: { allowSearchIndexing: true },
      }),
    );
  });

  it("rejects creating a public share for a job on a private task", async () => {
    requireJobShareCollaborationMock.mockResolvedValue({
      id: "job_123",
      userId: "user_123",
      taskId: "tsk_123",
    });
    taskFindUniqueMock.mockResolvedValue({ visibility: "PRIVATE" });
    const app = createApp();

    const response = await app.request("http://localhost/job_123/share", {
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

  it("creates a share for an owned job", async () => {
    const app = createApp();

    const response = await app.request("http://localhost/job_123/share", {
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
        where: { jobId: "job_123" },
        update: { allowSearchIndexing: true },
      }),
    );
    expect(body.data).toMatchObject({
      id: "share_123",
      jobId: "job_123",
      token: "public-share-token",
      allowSearchIndexing: true,
    });
  });

  it("returns 401 for unauthenticated requests", async () => {
    authContextState.current = null;
    const app = createApp();

    const response = await app.request("http://localhost/job_123/share", {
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

  it("creates a share for another member's job in the same workspace", async () => {
    requireJobShareCollaborationMock.mockResolvedValue({
      id: "job_123",
      userId: "other_member_456",
      taskId: null,
    });
    const app = createApp();

    const response = await app.request("http://localhost/job_123/share", {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        allowSearchIndexing: true,
      }),
    });

    expect(response.status).toBe(200);
    expect(publicShareUpsertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { jobId: "job_123" },
        update: { allowSearchIndexing: true },
      }),
    );
  });

  it("propagates a 403 from the access check", async () => {
    requireJobShareCollaborationMock.mockRejectedValueOnce(
      forbidden("Task is parked"),
    );
    const app = createApp();

    const response = await app.request("http://localhost/job_123/share", {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        allowSearchIndexing: true,
      }),
    });

    expect(response.status).toBe(403);
    expect(publicShareUpsertMock).not.toHaveBeenCalled();
  });

  it("returns 404 when the job is not reachable (no existence leak)", async () => {
    requireJobShareCollaborationMock.mockRejectedValueOnce(
      notFound("Job not found"),
    );
    const app = createApp();

    const response = await app.request("http://localhost/job_123/share", {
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

  it("writes scalar jobId without cross-schema includes on the split layout", async () => {
    networkUsesSharedSchemaMock.mockReturnValueOnce(false);
    const app = createApp();

    const response = await app.request("http://localhost/job_123/share", {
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
      where: { jobId: "job_123" },
      create: {
        jobId: "job_123",
        allowSearchIndexing: true,
        token: expect.any(String),
      },
      update: {
        allowSearchIndexing: true,
      },
    });
  });
});
