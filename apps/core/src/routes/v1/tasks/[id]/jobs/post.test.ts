import { TaskStatus, VendorTrustTier } from "@sokosumi/database";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import type { AuthVariables } from "@/middleware/auth";
import { testNetworkScope } from "@/test-fixtures/network-scope";
import { TEST_VENDOR_ID } from "@/test-fixtures/vendor.js";

import mountPostTaskJob from "./post";

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});

const { createAgentJobForUserMock, flattenJobMock, requireTaskAccessMock } =
  vi.hoisted(() => ({
    createAgentJobForUserMock: vi.fn(),
    flattenJobMock: vi.fn(),
    requireTaskAccessMock: vi.fn(),
  }));

vi.mock("@/helpers/access-control", () => ({
  requireTaskCollaboration: requireTaskAccessMock,
}));

vi.mock("@/helpers/job", () => ({
  createAgentJobForUser: createAgentJobForUserMock,
}));

vi.mock("@/types/job", () => ({
  flattenJob: flattenJobMock,
}));

const requireTaskDailyCreditsMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/soko-bot/daily-credit-cap", () => ({
  requireDailyCredits: vi.fn(),
  requireTaskDailyCredits: requireTaskDailyCreditsMock,
}));

/** The request's scope, told apart by identity. */
const REQUEST_SCOPE = testNetworkScope();

describe("POST /tasks/{id}/jobs", () => {
  function createApp(authContext: AuthVariables["authContext"]) {
    const app = new OpenAPIHonoWithAuth();

    app.use("*", async (c, next) => {
      c.set("isAuthenticated", true);
      c.set(
        "authContext",
        authContext.actor === "coworker" && authContext.trustTier === undefined
          ? {
              ...authContext,
              trustTier: VendorTrustTier.FIRST_PARTY,
              legacyUnrestricted: true,
            }
          : authContext,
      );
      c.set("networkScope", REQUEST_SCOPE);

      return await next();
    });

    mountPostTaskJob(app);

    return app;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    requireTaskAccessMock.mockResolvedValue({
      id: "tsk_123",
      ownerId: "user_123",
      organizationId: "org_123",
      workspaceId: "11111111-1111-7111-8111-111111111111",
      status: TaskStatus.READY,
    });
    createAgentJobForUserMock.mockResolvedValue({
      id: "job_123",
    });
    flattenJobMock.mockReturnValue({
      id: "job_123",
      createdAt: "2026-04-02T08:00:00.000Z",
      updatedAt: "2026-04-02T08:00:00.000Z",
      completedAt: null,
      agentId: "agent_123",
      ownerId: "user_123",
      creator: null,
      owner: {
        id: "user_123",
        name: "Ada Lovelace",
        image: null,
      },
      userId: "user_123",
      organizationId: "org_123",
      taskId: "tsk_123",
      name: null,
      jobType: "FREE",
      status: "processing",
      credits: 0,
      jobStatusSettled: false,
      onChainStatus: null,
      onChainTransactionHash: null,
      result: null,
      resultHash: null,
      workspace: {
        id: "11111111-1111-7111-8111-111111111111",
        organizationId: "org_123",
        organization: {
          id: "org_123",
          name: "Acme Labs",
          slug: "acme-labs",
        },
      },
      user: {
        id: "user_123",
        name: "Ada Lovelace",
        image: null,
      },
      organization: {
        id: "org_123",
        name: "Acme Labs",
        slug: "acme-labs",
      },
    });
  });

  const requestBody = JSON.stringify({
    agentId: "agent_123",
    inputSchema: {
      input_data: [
        {
          id: "prompt",
          type: "string",
          name: "Prompt",
        },
      ],
    },
    inputData: {
      prompt: "hello",
    },
    maxCredits: 5,
  });

  it("inherits workspace placement from the parent task", async () => {
    const app = createApp({
      actor: "coworker",
      coworkerId: "cow_123",
      vendorId: TEST_VENDOR_ID,
    });

    const response = await app.request("http://localhost/tsk_123/jobs", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: requestBody,
    });

    expect(response.status).toBe(201);
    expect(createAgentJobForUserMock).toHaveBeenCalledWith(
      expect.objectContaining({
        owner: {
          ownerId: "user_123",
          organizationId: "org_123",
          workspaceId: "11111111-1111-7111-8111-111111111111",
        },
        taskContext: {
          taskId: "tsk_123",
        },
        creator: { kind: "coworker", coworkerId: "cow_123" },
      }),
    );
    // The request's own Network, not one the route names.
    expect(createAgentJobForUserMock.mock.calls[0]?.[0].scope).toBe(
      REQUEST_SCOPE,
    );
  });

  it("makes a Job without an Owner for a Task without an Owner", async () => {
    requireTaskAccessMock.mockResolvedValue({
      id: "tsk_123",
      ownerId: null,
      creatorUserId: null,
      organizationId: "org_123",
      workspaceId: "11111111-1111-7111-8111-111111111111",
      status: TaskStatus.READY,
    });
    const app = createApp({
      actor: "coworker",
      coworkerId: "cow_123",
      vendorId: TEST_VENDOR_ID,
    });

    const response = await app.request("http://localhost/tsk_123/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: requestBody,
    });

    expect(response.status).toBe(201);
    expect(createAgentJobForUserMock).toHaveBeenCalledWith(
      expect.objectContaining({
        owner: {
          ownerId: null,
          organizationId: "org_123",
          workspaceId: "11111111-1111-7111-8111-111111111111",
        },
        creator: { kind: "coworker", coworkerId: "cow_123" },
      }),
    );
  });

  it("uses assigned-agent collaboration, not delegation, to resolve the task", async () => {
    const app = createApp({
      actor: "coworker",
      coworkerId: "cow_123",
      vendorId: TEST_VENDOR_ID,
      context: {
        userId: "user_123",
        organizationId: "org_123",
      },
    });

    const response = await app.request("http://localhost/tsk_123/jobs", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: requestBody,
    });

    // Assignment is enforced inside the shared agent collaboration helper.
    expect(response.status).toBe(201);
    expect(requireTaskAccessMock).toHaveBeenCalledWith(
      expect.objectContaining({
        actor: "coworker",
        coworkerId: "cow_123",
        vendorId: TEST_VENDOR_ID,
      }),
      "tsk_123",
    );
  });

  it("checks the Task's bot limit before a Coworker's seller starts and with the debit", async () => {
    const app = createApp({
      actor: "coworker",
      coworkerId: "cow_123",
      vendorId: TEST_VENDOR_ID,
    });
    await app.request("/tsk_123/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: requestBody,
    });
    const [{ beforeSellerStart, authorize }] =
      createAgentJobForUserMock.mock.calls[0]!;
    requireTaskDailyCreditsMock.mockRejectedValue(new Error("over the limit"));

    await expect(beforeSellerStart(5n)).rejects.toThrow("over the limit");
    const tx = {};
    await expect(authorize(tx, 5n)).rejects.toThrow("over the limit");
    expect(requireTaskDailyCreditsMock).toHaveBeenLastCalledWith(
      tx,
      "tsk_123",
      5n,
    );
  });

  it("creates a job for the assigned soko bot", async () => {
    const app = createApp({
      actor: "sokoBot",
      scope: "personal",
      sokoBotId: "22222222-2222-7222-8222-222222222222",
      userId: "user_123",
      workspaceId: "11111111-1111-7111-8111-111111111111",
      organizationId: "org_123",
    });

    const response = await app.request("http://localhost/tsk_123/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: requestBody,
    });

    expect(response.status).toBe(201);
    expect(requireTaskAccessMock).toHaveBeenCalledWith(
      expect.objectContaining({
        actor: "sokoBot",
        scope: "personal",
        sokoBotId: "22222222-2222-7222-8222-222222222222",
      }),
      "tsk_123",
    );
    expect(createAgentJobForUserMock).toHaveBeenCalledWith(
      expect.objectContaining({
        creator: {
          kind: "soko_bot",
          sokoBotId: "22222222-2222-7222-8222-222222222222",
        },
      }),
    );
  });

  it("rejects a non-finite maxCredits before creating a job", async () => {
    const app = createApp({
      actor: "coworker",
      coworkerId: "cow_123",
      vendorId: TEST_VENDOR_ID,
    });
    const raw = requestBody.replace('"maxCredits":5', '"maxCredits":1e400');

    const response = await app.request("http://localhost/tsk_123/jobs", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: raw,
    });

    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(createAgentJobForUserMock).not.toHaveBeenCalled();
  });
});
