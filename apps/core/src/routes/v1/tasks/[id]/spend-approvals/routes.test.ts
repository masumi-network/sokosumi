import {
  CoworkerGrantStatus,
  CoworkerSpendPolicy,
  MemberRole,
  TaskSpendApprovalRail,
  TaskSpendApprovalReason,
  TaskSpendApprovalStatus,
  TaskStatus,
} from "@sokosumi/database";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getWebAppBaseUrl } from "@/config/env";
import { errorHandler } from "@/helpers/error-handler.js";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import type {
  AuthenticationContext,
  UserAuthenticationContext,
} from "@/middleware/auth";
import {
  agentCredentials,
  expectPersonApprovalRequired,
} from "@/test-fixtures/person-approval";

const {
  prismaTransactionMock,
  prismaExecuteRawMock,
  prismaQueryRawMock,
  workspaceFindFirstMock,
  workspaceFindUniqueMock,
  taskFindFirstMock,
  taskFindUniqueMock,
  taskUpdateMock,
  taskUpdateManyMock,
  taskEventCreateMock,
  approvalFindFirstMock,
  approvalFindUniqueOrThrowMock,
  approvalUpdateMock,
  approvalUpdateManyMock,
  memberFindUniqueMock,
  coworkerGrantFindUniqueMock,
  coworkerGrantUpsertMock,
  requireWorkspaceConsentAccessMock,
  dispatchTaskNotificationMock,
  requireTaskReadForRouteVarsMock,
  getCoworkerGrantMock,
} = vi.hoisted(() => ({
  prismaTransactionMock: vi.fn(),
  prismaExecuteRawMock: vi.fn(),
  prismaQueryRawMock: vi.fn(),
  workspaceFindFirstMock: vi.fn(),
  workspaceFindUniqueMock: vi.fn(),
  taskFindFirstMock: vi.fn(),
  taskFindUniqueMock: vi.fn(),
  taskUpdateMock: vi.fn(),
  taskUpdateManyMock: vi.fn(),
  taskEventCreateMock: vi.fn().mockResolvedValue({ id: "evt_1" }),
  approvalFindFirstMock: vi.fn(),
  approvalFindUniqueOrThrowMock: vi.fn(),
  approvalUpdateMock: vi.fn(),
  approvalUpdateManyMock: vi.fn(),
  memberFindUniqueMock: vi.fn(),
  coworkerGrantFindUniqueMock: vi.fn(),
  coworkerGrantUpsertMock: vi.fn(),
  requireWorkspaceConsentAccessMock: vi.fn(),
  dispatchTaskNotificationMock: vi.fn().mockResolvedValue(undefined),
  requireTaskReadForRouteVarsMock: vi.fn(),
  getCoworkerGrantMock: vi.fn(),
}));

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});

vi.mock("@/lib/db/prisma", () => ({
  default: {
    $transaction: prismaTransactionMock,
    $executeRaw: prismaExecuteRawMock,
    $queryRaw: prismaQueryRawMock,
    workspace: {
      findFirst: workspaceFindFirstMock,
      findUnique: workspaceFindUniqueMock,
    },
    task: {
      findFirst: taskFindFirstMock,
      findUnique: taskFindUniqueMock,
      update: taskUpdateMock,
      updateMany: taskUpdateManyMock,
    },
    taskEvent: {
      create: taskEventCreateMock,
    },
    taskSpendApproval: {
      findFirst: approvalFindFirstMock,
      findUniqueOrThrow: approvalFindUniqueOrThrowMock,
      update: approvalUpdateMock,
      updateMany: approvalUpdateManyMock,
    },
    member: {
      findUnique: memberFindUniqueMock,
    },
    coworkerGrant: {
      findUnique: coworkerGrantFindUniqueMock,
      upsert: coworkerGrantUpsertMock,
    },
  },
}));

vi.mock("@/routes/v1/workspaces/[id]/ad-data-consent/access", () => ({
  requireWorkspaceConsentAccess: requireWorkspaceConsentAccessMock,
}));

vi.mock("@/helpers/access-control", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/helpers/access-control")>();
  return {
    ...actual,
    requireTaskReadForRouteVars: requireTaskReadForRouteVarsMock,
  };
});

vi.mock("@/helpers/coworker-grants", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/helpers/coworker-grants")>();
  return {
    ...actual,
    getCoworkerGrant: getCoworkerGrantMock,
  };
});

vi.mock("@/helpers/task-notifications", () => ({
  dispatchTaskNotification: dispatchTaskNotificationMock,
}));

import mountTaskSpendApprovalRoutes from "./routes";

const APPROVAL_ID = "11111111-1111-4111-8111-111111111111";
const WORKSPACE_ID = "22222222-2222-4222-8222-222222222222";
const CENTS = 10_000_000_000n;

function createApp(authContext: AuthenticationContext) {
  const app = new OpenAPIHonoWithAuth();
  app.onError(errorHandler);
  app.use("*", async (c, next) => {
    c.set("requestId", "req_spend_approval_test");
    c.set("isAuthenticated", true);
    c.set("authContext", authContext);
    c.set("workspaceContext", {
      workspaceId: WORKSPACE_ID,
      userId: authContext.actor === "user" ? authContext.userId : null,
      organizationId: null,
    });
    return await next();
  });
  mountTaskSpendApprovalRoutes(app);
  return app;
}

const ownerAuth: UserAuthenticationContext = {
  actor: "user",
  authenticationMethod: "session",
  userId: "user_owner",
  organizationId: null,
  role: "user",
};

describe("Task spend-approval & viewed routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    taskEventCreateMock.mockResolvedValue({ id: "evt_1" });
    dispatchTaskNotificationMock.mockResolvedValue(undefined);
    requireWorkspaceConsentAccessMock.mockResolvedValue(undefined);
    prismaExecuteRawMock.mockResolvedValue(1);
    prismaQueryRawMock.mockResolvedValue([{ id: APPROVAL_ID }]);
    coworkerGrantFindUniqueMock.mockResolvedValue(null);
    getCoworkerGrantMock.mockResolvedValue(null);
    approvalUpdateManyMock.mockResolvedValue({ count: 1 });
    taskUpdateManyMock.mockResolvedValue({ count: 1 });
    requireTaskReadForRouteVarsMock.mockResolvedValue({
      id: "tsk_1",
      ownerId: "user_owner",
    });
    workspaceFindFirstMock.mockResolvedValue({ id: WORKSPACE_ID });
    workspaceFindUniqueMock.mockResolvedValue({
      userId: "user_owner",
      organizationId: null,
    });
    prismaTransactionMock.mockImplementation(
      async (callback: (tx: unknown) => unknown) =>
        callback({
          $executeRaw: prismaExecuteRawMock,
          $queryRaw: prismaQueryRawMock,
          workspace: {
            findFirst: workspaceFindFirstMock,
            findUnique: workspaceFindUniqueMock,
          },
          task: {
            findFirst: taskFindFirstMock,
            findUnique: taskFindUniqueMock,
            update: taskUpdateMock,
            updateMany: taskUpdateManyMock,
          },
          taskEvent: {
            create: taskEventCreateMock,
          },
          taskSpendApproval: {
            findFirst: approvalFindFirstMock,
            findUniqueOrThrow: approvalFindUniqueOrThrowMock,
            update: approvalUpdateMock,
            updateMany: approvalUpdateManyMock,
          },
          member: { findUnique: memberFindUniqueMock },
          coworkerGrant: {
            findUnique: coworkerGrantFindUniqueMock,
            upsert: coworkerGrantUpsertMock,
          },
        }),
    );
  });

  function stubPendingApproval(organizationId: string | null = null) {
    const taskRow = {
      id: "tsk_1",
      name: "Test Task",
      ownerId: "user_owner",
      assigneeId: "cow_tp",
      assigneeUserId: null,
      organizationId,
      workspaceId: WORKSPACE_ID,
      projectId: null,
      status: TaskStatus.APPROVAL_REQUIRED,
      maxCents: null as bigint | null,
      project: null,
      assignee: { name: "External Bot" },
      assigneeSokoBot: null,
    };
    taskFindFirstMock.mockResolvedValue(taskRow);
    taskFindUniqueMock.mockResolvedValue(taskRow);
    workspaceFindFirstMock.mockResolvedValue({ id: WORKSPACE_ID });
    workspaceFindUniqueMock.mockResolvedValue({
      userId: organizationId ? null : "user_owner",
      organizationId,
    });
    approvalFindFirstMock.mockResolvedValue({
      id: APPROVAL_ID,
      createdAt: new Date("2026-12-07T12:00:00Z"),
      taskId: "tsk_1",
      coworkerId: "cow_tp",
      workspaceId: WORKSPACE_ID,
      network: "mainnet",
      rail: TaskSpendApprovalRail.MASUMI_PAYMENT,
      agentId: "agent_1",
      agentName: "Research Agent",
      quotedCents: 35_000_000_000n,
      reason: TaskSpendApprovalReason.APPROVE_EACH,
      overageCents: null,
      status: TaskSpendApprovalStatus.PENDING,
      expiresAt: new Date(Date.now() + 3_600_000),
      approvedAt: null,
      consumedAt: null,
      coworker: { name: "External Bot" },
    });
    const updatedApprovalState: { status: TaskSpendApprovalStatus } = {
      status: TaskSpendApprovalStatus.APPROVED,
    };
    approvalUpdateManyMock.mockImplementation(async ({ data }) => {
      if (data?.status) {
        updatedApprovalState.status = data.status;
      }
      return { count: 1 };
    });
    approvalFindUniqueOrThrowMock.mockImplementation(async () => ({
      id: APPROVAL_ID,
      createdAt: new Date("2026-12-07T12:00:00Z"),
      taskId: "tsk_1",
      coworkerId: "cow_tp",
      workspaceId: WORKSPACE_ID,
      network: "mainnet",
      rail: TaskSpendApprovalRail.MASUMI_PAYMENT,
      agentId: "agent_1",
      agentName: "Research Agent",
      quotedCents: 35_000_000_000n,
      reason: TaskSpendApprovalReason.APPROVE_EACH,
      overageCents: null,
      status: updatedApprovalState.status,
      expiresAt: new Date(Date.now() + 3_600_000),
      approvedAt:
        updatedApprovalState.status === TaskSpendApprovalStatus.APPROVED
          ? new Date()
          : null,
      consumedAt: null,
      coworker: { name: "External Bot" },
    }));
    approvalUpdateMock.mockImplementation(async ({ data }) => ({
      id: APPROVAL_ID,
      createdAt: new Date("2026-12-07T12:00:00Z"),
      taskId: "tsk_1",
      coworkerId: "cow_tp",
      workspaceId: WORKSPACE_ID,
      network: "mainnet",
      rail: TaskSpendApprovalRail.MASUMI_PAYMENT,
      agentId: "agent_1",
      agentName: "Research Agent",
      quotedCents: 35_000_000_000n,
      reason: TaskSpendApprovalReason.APPROVE_EACH,
      overageCents: null,
      status: data.status,
      expiresAt: data.expiresAt ?? new Date(Date.now() + 3_600_000),
      approvedAt: data.approvedAt ?? null,
      consumedAt: null,
      coworker: { name: "External Bot" },
    }));
  }

  it("approves with mode=auto_approve_task, enables Task cap & autoApproveSpendWithinCap, and sets Task READY", async () => {
    stubPendingApproval();
    const app = createApp(ownerAuth);

    const res = await app.request(
      `http://localhost/tsk_1/spend-approvals/${APPROVAL_ID}/approve`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "auto_approve_task",
          newTaskMaxCredits: 10,
        }),
      },
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { status: string } };
    expect(body.data.status).toBe(TaskSpendApprovalStatus.APPROVED);
    expect(taskUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "tsk_1" },
        data: expect.objectContaining({
          status: TaskStatus.READY,
          maxCents: 10n * CENTS,
          autoApproveSpendWithinCap: true,
        }),
      }),
    );
  });

  it("forbids a plain org member (Task owner) from raising the workspace grant daily cap", async () => {
    stubPendingApproval("org_1");
    memberFindUniqueMock.mockResolvedValue({ role: MemberRole.MEMBER });
    const app = createApp({ ...ownerAuth, organizationId: "org_1" });

    const res = await app.request(
      `http://localhost/tsk_1/spend-approvals/${APPROVAL_ID}/approve`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "raise_grant_cap",
          newDailyMaxCredits: 50,
        }),
      },
    );

    expect(res.status).toBe(403);
    expect(coworkerGrantUpsertMock).not.toHaveBeenCalled();
  });

  it("allows an org admin to raise the workspace daily cap and approve", async () => {
    stubPendingApproval("org_1");
    memberFindUniqueMock.mockResolvedValue({ role: MemberRole.ADMIN });
    const app = createApp({
      actor: "user",
      authenticationMethod: "session",
      userId: "user_admin",
      organizationId: "org_1",
      role: "user",
    });

    const res = await app.request(
      `http://localhost/tsk_1/spend-approvals/${APPROVAL_ID}/approve`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "raise_grant_cap",
          newDailyMaxCredits: 50,
        }),
      },
    );

    expect(res.status).toBe(200);
    expect(coworkerGrantUpsertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        update: expect.objectContaining({
          maxDailyCents: 50n * CENTS,
        }),
      }),
    );
  });

  it("denies a pending approval and returns the Task to READY", async () => {
    stubPendingApproval();
    const app = createApp(ownerAuth);

    const res = await app.request(
      `http://localhost/tsk_1/spend-approvals/${APPROVAL_ID}/deny`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "Too expensive" }),
      },
    );

    expect(res.status).toBe(200);
    expect(approvalUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: APPROVAL_ID,
          taskId: "tsk_1",
          status: TaskSpendApprovalStatus.PENDING,
        }),
        data: expect.objectContaining({
          status: TaskSpendApprovalStatus.DENIED,
        }),
      }),
    );
    expect(taskUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "tsk_1", status: TaskStatus.APPROVAL_REQUIRED },
        data: { status: TaskStatus.READY },
      }),
    );
  });

  it("rejects stale concurrent approval decision with 409 when conditional transition matches 0 rows", async () => {
    stubPendingApproval();
    approvalUpdateManyMock.mockResolvedValueOnce({ count: 0 });
    const app = createApp(ownerAuth);

    const res = await app.request(
      `http://localhost/tsk_1/spend-approvals/${APPROVAL_ID}/approve`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "once" }),
      },
    );

    expect(res.status).toBe(409);
  });

  it("bounds an existing high Task cap down to the grant ceiling when non-admin enables auto_approve_task without newTaskMaxCredits", async () => {
    stubPendingApproval("org_1");
    memberFindUniqueMock.mockResolvedValue({ role: MemberRole.MEMBER });
    taskFindFirstMock.mockResolvedValue({
      id: "tsk_1",
      name: "Test Task",
      ownerId: "user_owner",
      assigneeId: "cow_tp",
      assigneeUserId: null,
      organizationId: "org_1",
      workspaceId: WORKSPACE_ID,
      projectId: null,
      status: TaskStatus.APPROVAL_REQUIRED,
      maxCents: 100n * CENTS,
      project: null,
      assignee: { name: "External Bot" },
      assigneeSokoBot: null,
    });
    coworkerGrantFindUniqueMock.mockResolvedValue({
      defaultTaskMaxCents: 10n * CENTS,
      maxDailyCents: 20n * CENTS,
    });

    const app = createApp({ ...ownerAuth, organizationId: "org_1" });
    const res = await app.request(
      `http://localhost/tsk_1/spend-approvals/${APPROVAL_ID}/approve`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "auto_approve_task" }),
      },
    );

    expect(res.status).toBe(200);
    expect(taskUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "tsk_1" },
        data: expect.objectContaining({
          autoApproveSpendWithinCap: true,
          maxCents: 10n * CENTS,
        }),
      }),
    );
  });

  it("records ownerLastViewedAt on POST /{id}/viewed for the Task owner", async () => {
    requireTaskReadForRouteVarsMock.mockResolvedValueOnce({
      id: "tsk_1",
      ownerId: "user_owner",
    });
    taskUpdateMock.mockResolvedValue({
      id: "tsk_1",
      ownerLastViewedAt: new Date(),
    });
    const app = createApp(ownerAuth);

    const res = await app.request("http://localhost/tsk_1/viewed", {
      method: "POST",
    });

    expect(res.status).toBe(200);
    expect(taskUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "tsk_1" },
        data: { ownerLastViewedAt: expect.any(Date) },
      }),
    );
  });

  it("forbids a removed org member who is still task.ownerId from approving org spend", async () => {
    stubPendingApproval("org_1");
    memberFindUniqueMock.mockResolvedValue(null);
    const app = createApp({ ...ownerAuth, organizationId: "org_1" });

    const res = await app.request(
      `http://localhost/tsk_1/spend-approvals/${APPROVAL_ID}/approve`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "once" }),
      },
    );

    expect(res.status).toBe(403);
    expect(approvalUpdateManyMock).not.toHaveBeenCalled();
  });

  it("rejects approval when persisted grant is PENDING or expired", async () => {
    stubPendingApproval();
    getCoworkerGrantMock.mockResolvedValueOnce({
      id: "g_pending",
      status: CoworkerGrantStatus.PENDING,
      pausedAt: null,
      expiresAt: null,
      scopes: ["credits.spend_agents"],
      spendPolicy: CoworkerSpendPolicy.CAPPED,
    });
    const app = createApp(ownerAuth);

    const pendingRes = await app.request(
      `http://localhost/tsk_1/spend-approvals/${APPROVAL_ID}/approve`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "once" }),
      },
    );
    expect(pendingRes.status).toBe(403);

    getCoworkerGrantMock.mockResolvedValueOnce({
      id: "g_expired",
      status: CoworkerGrantStatus.GRANTED,
      pausedAt: null,
      expiresAt: new Date(Date.now() - 60_000),
      scopes: ["credits.spend_agents"],
      spendPolicy: CoworkerSpendPolicy.CAPPED,
    });
    const expiredRes = await app.request(
      `http://localhost/tsk_1/spend-approvals/${APPROVAL_ID}/approve`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "once" }),
      },
    );
    expect(expiredRes.status).toBe(403);
  });

  it("rejects mode=auto_approve_task when requested cap is below quoted amount and rejects mode=raise_grant_cap when new daily cap is not higher", async () => {
    stubPendingApproval();
    const app = createApp(ownerAuth);

    // Quoted amount in stubPendingApproval is 3.5 credits (35_000_000_000n cents).
    const lowAutoRes = await app.request(
      `http://localhost/tsk_1/spend-approvals/${APPROVAL_ID}/approve`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "auto_approve_task",
          newTaskMaxCredits: 2,
        }),
      },
    );
    expect(lowAutoRes.status).toBe(400);

    getCoworkerGrantMock.mockResolvedValueOnce({
      id: "g_1",
      status: CoworkerGrantStatus.GRANTED,
      pausedAt: null,
      expiresAt: null,
      scopes: ["credits.spend_agents"],
      spendPolicy: CoworkerSpendPolicy.CAPPED,
      maxDailyCents: 100n * CENTS,
    });
    const lowerDailyRes = await app.request(
      `http://localhost/tsk_1/spend-approvals/${APPROVAL_ID}/approve`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "raise_grant_cap",
          newDailyMaxCredits: 50,
        }),
      },
    );
    expect(lowerDailyRes.status).toBe(400);
    expect(coworkerGrantUpsertMock).not.toHaveBeenCalled();
  });

  it("commits EXPIRED status and unlocks Task before returning 403 on expired approval", async () => {
    stubPendingApproval();
    approvalFindFirstMock
      .mockResolvedValueOnce({
        coworkerId: "cow_tp",
        workspaceId: WORKSPACE_ID,
      })
      .mockResolvedValueOnce({
        id: APPROVAL_ID,
        createdAt: new Date("2026-12-07T12:00:00Z"),
        taskId: "tsk_1",
        coworkerId: "cow_tp",
        workspaceId: WORKSPACE_ID,
        network: "mainnet",
        rail: TaskSpendApprovalRail.MASUMI_PAYMENT,
        agentId: "agent_1",
        agentName: "Research Agent",
        quotedCents: 35_000_000_000n,
        reason: TaskSpendApprovalReason.APPROVE_EACH,
        overageCents: null,
        status: TaskSpendApprovalStatus.PENDING,
        expiresAt: new Date(Date.now() - 60_000),
        approvedAt: null,
        consumedAt: null,
        coworker: { name: "External Bot" },
      })
      .mockResolvedValueOnce(null);

    const app = createApp(ownerAuth);
    const res = await app.request(
      `http://localhost/tsk_1/spend-approvals/${APPROVAL_ID}/approve`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "once" }),
      },
    );

    expect(res.status).toBe(403);
    expect(approvalUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { status: TaskSpendApprovalStatus.EXPIRED },
      }),
    );
    expect(taskUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "tsk_1", status: TaskStatus.APPROVAL_REQUIRED },
        data: { status: TaskStatus.READY },
      }),
    );
  });

  it("rejects approval with 409 when task assignee changed or task is canceled", async () => {
    stubPendingApproval(null);
    taskFindFirstMock.mockResolvedValue({
      id: "tsk_1",
      name: "Test Task",
      ownerId: "user_owner",
      assigneeId: "cow_other",
      assigneeUserId: null,
      organizationId: null,
      workspaceId: WORKSPACE_ID,
      projectId: null,
      status: TaskStatus.APPROVAL_REQUIRED,
      maxCents: null,
      project: null,
      assignee: { name: "Other Bot" },
      assigneeSokoBot: null,
    });

    const app = createApp(ownerAuth);
    const reassignedRes = await app.request(
      `http://localhost/tsk_1/spend-approvals/${APPROVAL_ID}/approve`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "once" }),
      },
    );
    expect(reassignedRes.status).toBe(409);

    taskFindFirstMock.mockResolvedValue({
      id: "tsk_1",
      name: "Test Task",
      ownerId: "user_owner",
      assigneeId: "cow_tp",
      assigneeUserId: null,
      organizationId: null,
      workspaceId: WORKSPACE_ID,
      projectId: null,
      status: TaskStatus.CANCELED,
      maxCents: null,
      project: null,
      assignee: { name: "External Bot" },
      assigneeSokoBot: null,
    });

    const canceledRes = await app.request(
      `http://localhost/tsk_1/spend-approvals/${APPROVAL_ID}/approve`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "once" }),
      },
    );
    expect(canceledRes.status).toBe(409);
  });

  it.each(agentCredentials(ownerAuth))(
    "rejects spend approval for %s with person_approval_required (ADR 0077)",
    async (_label, auth) => {
      const app = createApp(auth);
      const res = await app.request(
        `http://localhost/tsk_1/spend-approvals/${APPROVAL_ID}/approve`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mode: "once" }),
        },
      );

      await expectPersonApprovalRequired(
        res,
        new URL("/tasks/tsk_1", getWebAppBaseUrl()).toString(),
      );
    },
  );

  it.each([
    ["an API key", { ...ownerAuth, authenticationMethod: "api_key" as const }],
    [
      "an OAuth token",
      {
        ...ownerAuth,
        authenticationMethod: "oauth" as const,
        oauthClientId: "cli_client",
      },
    ],
  ])("allows %s to deny spend approvals", async (_label, auth) => {
    stubPendingApproval();
    const app = createApp(auth);
    const res = await app.request(
      `http://localhost/tsk_1/spend-approvals/${APPROVAL_ID}/deny`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "Over budget" }),
      },
    );

    expect(res.status).toBe(200);
  });
});
