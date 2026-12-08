import {
  MemberRole,
  TaskSpendApprovalRail,
  TaskSpendApprovalReason,
  TaskSpendApprovalStatus,
  TaskStatus,
} from "@sokosumi/database";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { errorHandler } from "@/helpers/error-handler.js";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import type { AuthenticationContext } from "@/middleware/auth";

const {
  prismaTransactionMock,
  taskFindFirstMock,
  taskFindUniqueMock,
  taskUpdateMock,
  taskUpdateManyMock,
  taskEventCreateMock,
  approvalFindFirstMock,
  approvalUpdateMock,
  memberFindUniqueMock,
  coworkerGrantUpsertMock,
  dispatchTaskNotificationMock,
} = vi.hoisted(() => ({
  prismaTransactionMock: vi.fn(),
  taskFindFirstMock: vi.fn(),
  taskFindUniqueMock: vi.fn(),
  taskUpdateMock: vi.fn(),
  taskUpdateManyMock: vi.fn(),
  taskEventCreateMock: vi.fn().mockResolvedValue({ id: "evt_1" }),
  approvalFindFirstMock: vi.fn(),
  approvalUpdateMock: vi.fn(),
  memberFindUniqueMock: vi.fn(),
  coworkerGrantUpsertMock: vi.fn(),
  dispatchTaskNotificationMock: vi.fn().mockResolvedValue(undefined),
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
      update: approvalUpdateMock,
    },
    member: {
      findUnique: memberFindUniqueMock,
    },
    coworkerGrant: {
      upsert: coworkerGrantUpsertMock,
    },
  },
}));

vi.mock("@/helpers/coworker-grants", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/helpers/coworker-grants")>();
  return {
    ...actual,
    getCoworkerGrant: vi.fn().mockResolvedValue(null),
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

const ownerAuth: AuthenticationContext = {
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
    prismaTransactionMock.mockImplementation(
      async (callback: (tx: unknown) => unknown) =>
        callback({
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
            update: approvalUpdateMock,
          },
          member: { findUnique: memberFindUniqueMock },
          coworkerGrant: { upsert: coworkerGrantUpsertMock },
        }),
    );
  });

  function stubPendingApproval(organizationId: string | null = null) {
    const taskRow = {
      id: "tsk_1",
      name: "Test Task",
      ownerId: "user_owner",
      assigneeUserId: null,
      organizationId,
      workspaceId: WORKSPACE_ID,
      projectId: null,
      status: TaskStatus.APPROVAL_REQUIRED,
      project: null,
      assignee: { name: "External Bot" },
      assigneeSokoBot: null,
    };
    taskFindFirstMock.mockResolvedValue(taskRow);
    taskFindUniqueMock.mockResolvedValue(taskRow);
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
    expect(approvalUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: TaskSpendApprovalStatus.DENIED,
        }),
      }),
    );
    expect(taskUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "tsk_1" },
        data: { status: TaskStatus.READY },
      }),
    );
  });

  it("records ownerLastViewedAt on POST /{id}/viewed for the Task owner", async () => {
    taskFindFirstMock.mockResolvedValue({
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
});
