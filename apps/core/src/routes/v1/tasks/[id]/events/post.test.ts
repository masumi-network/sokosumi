import {
  Channel,
  NotificationKind,
  TaskStatus,
  TaskVisibility,
  VendorTrustTier,
} from "@sokosumi/database";
import { CORE_API_ERROR_KINDS, convertCreditsToCents } from "@sokosumi/utils";
import { expectConsole } from "@sokosumi/utils/test-console";
import { HTTPException } from "hono/http-exception";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LIMITS } from "@/config/constants";
import { forbidden } from "@/helpers/error";
import { errorHandler } from "@/helpers/error-handler";
import { requireAssignedOrganizationSeat } from "@/helpers/organization-assigned-seat";
import { coreEvlogMiddleware } from "@/lib/evlog";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import type { Network } from "@/lib/network";
import type { AuthenticationContext } from "@/middleware/auth";
import {
  expectBackgroundProbe,
  probeBackgroundFailure,
} from "@/test/background-probe";
import {
  causeMessage,
  coreLogEvents,
  expectCoreLog,
  expectCoreLogWhys,
} from "@/test/core-log";
import { testNetworkScope } from "@/test-fixtures/network-scope";
import { TEST_VENDOR_ID } from "@/test-fixtures/vendor.js";
import mountPostTaskEvents from "./post";

const requireAssignedOrganizationSeatMock = vi.hoisted(() => vi.fn());

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});

const {
  calculateCentsFromMasumiAmountStringsMock,
  createNotificationMock,
  deliverCalendarInvalidationsNowMock,
  processTaskPaymentClaimMock,
  createTaskPaymentClaimMock,
  createTaskEventTransactionMock,
  enqueueTaskOutputsFromMarkdownMock,
  cardanoV2ReadySourcesMock,
  requireRatesMock,
  sokoBotFindFirstMock,
  prismaTaskEventFindUniqueMock,
  prismaTaskFindFirstMock,
  prismaTaskFindUniqueMock,
  prismaTransactionMock,
  projectMemoryRefreshMock,
  publishTaskEventDataMock,
  requireTaskCommentAccessMock,
  requireTaskCollaborationMock,
  requireTaskStatusWriteAccessMock,
  requireTaskWorkerContextMock,
  verifyMasumiTaskPaymentCatalogMock,
  waitUntilCapturedPromises,
} = vi.hoisted(() => ({
  calculateCentsFromMasumiAmountStringsMock: vi.fn(),
  createNotificationMock: vi.fn(),
  deliverCalendarInvalidationsNowMock: vi.fn(),
  processTaskPaymentClaimMock: vi.fn(),
  createTaskPaymentClaimMock: vi.fn(),
  createTaskEventTransactionMock: vi.fn(),
  enqueueTaskOutputsFromMarkdownMock: vi.fn(),
  cardanoV2ReadySourcesMock: vi.fn(),
  requireRatesMock: vi.fn(),
  sokoBotFindFirstMock: vi.fn(),
  prismaTaskEventFindUniqueMock: vi.fn(),
  prismaTaskFindFirstMock: vi.fn(),
  prismaTaskFindUniqueMock: vi.fn(),
  prismaTransactionMock: vi.fn(),
  projectMemoryRefreshMock: vi.fn(),
  publishTaskEventDataMock: vi.fn(),
  requireTaskCommentAccessMock: vi.fn(),
  requireTaskCollaborationMock: vi.fn(),
  requireTaskStatusWriteAccessMock: vi.fn(),
  requireTaskWorkerContextMock: vi.fn(),
  verifyMasumiTaskPaymentCatalogMock: vi.fn(),
  waitUntilCapturedPromises: [] as Promise<unknown>[],
}));

vi.mock("@/helpers/calendar-invalidation", () => ({
  deliverCalendarInvalidationsNow: deliverCalendarInvalidationsNowMock,
}));

vi.mock("@/helpers/access-control", () => ({
  // Real lookup against the tx double, so seat tests see the workspace org.
  readWorkspaceOrganizationId: async (
    workspaceId: string,
    tx: {
      workspace: {
        findUnique: (args: unknown) => Promise<{
          organizationId: string | null;
        } | null>;
      };
    },
  ) =>
    (
      await tx.workspace.findUnique({
        where: { id: workspaceId },
        select: { organizationId: true },
      })
    )?.organizationId ?? null,
  requireTaskCollaboration: requireTaskCollaborationMock,
  requireTaskStatusWriteAccess: requireTaskStatusWriteAccessMock,
  requireTaskCommentAccess: requireTaskCommentAccessMock,
}));

vi.mock("@/helpers/task-worker-context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/helpers/task-worker-context")>()),
  requireTaskWorkerContext: requireTaskWorkerContextMock,
}));

vi.mock("@/helpers/notifications", () => ({
  createNotification: createNotificationMock,
}));

const notifyLowBalanceAfterChargeMock = vi.fn();

const notifyTaskStatusEventMock = vi.hoisted(() => vi.fn());
vi.mock("@/helpers/task-notifications", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/helpers/task-notifications")>();
  return { ...actual, notifyTaskStatusEvent: notifyTaskStatusEventMock };
});

vi.mock("@/helpers/billing-notifications", () => ({
  notifyLowBalanceAfterCharge: (...args: unknown[]) =>
    notifyLowBalanceAfterChargeMock(...args),
}));

vi.mock("@/helpers/task-credits", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/helpers/task-credits")>();
  return {
    ...actual,
    createTaskEventTransaction: createTaskEventTransactionMock,
  };
});

vi.mock("@/lib/ably/publish", () => ({
  publishChatRoomsChanged: vi.fn(),
  publishTaskEventData: publishTaskEventDataMock,
}));

vi.mock("@vercel/functions", () => ({
  waitUntil: vi.fn((promise: Promise<unknown>) => {
    waitUntilCapturedPromises.push(promise);
  }),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    $transaction: prismaTransactionMock,
    task: {
      findFirst: prismaTaskFindFirstMock,
      findUnique: prismaTaskFindUniqueMock,
    },
    taskEvent: {
      findUnique: prismaTaskEventFindUniqueMock,
    },
    sokoBot: {
      findFirst: sokoBotFindFirstMock,
    },
  },
}));

vi.mock("@/lib/agent-catalog/masumi-task-payment", () => ({
  verifyMasumiTaskPaymentCatalog: verifyMasumiTaskPaymentCatalogMock,
}));

vi.mock("@/lib/agent-catalog/availability", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/agent-catalog/availability")>();
  return {
    ...actual,
    cardanoV2ReadySources: cardanoV2ReadySourcesMock,
    requireRates: requireRatesMock,
  };
});

vi.mock("@/helpers/agent-cost", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/helpers/agent-cost")>();
  return {
    ...actual,
    calculateCentsFromMasumiAmountStrings:
      calculateCentsFromMasumiAmountStringsMock,
  };
});

vi.mock("@/services/task-payment-claim.service", () => ({
  createTaskPaymentClaim: createTaskPaymentClaimMock,
  processTaskPaymentClaim: processTaskPaymentClaimMock,
}));

vi.mock("@/services/project-memory.service", () => ({
  projectMemoryService: {
    refreshAfterTaskCompleted: projectMemoryRefreshMock,
  },
}));

vi.mock("@/services/source-import.service", () => ({
  sourceImportService: {
    enqueueTaskOutputsFromMarkdown: enqueueTaskOutputsFromMarkdownMock,
  },
}));

vi.mock("@/helpers/organization-assigned-seat", () => ({
  requireAssignedOrganizationSeat: requireAssignedOrganizationSeatMock,
}));

const TASK_ID = "tsk_123";
const USER_ID = "user_123";
const BOB_USER_ID = "user_bob";
const COWORKER_ID = "cow_123";

const validMasumiPaymentBody = {
  blockchainIdentifier: "0b00e04c0860a60c61066056281180462d0b12",
  identifierFromPurchaser: "aabbccddeeff00112233",
  agentIdentifier:
    "7e8bdaf2b2b919a3a4b94002cafb50086c0c845fe535d07a77ab7f7773756d6d617279426f74",
  sellerVkey: "0bde475ace6b116298363b268309fa62172f7208625a9a83eeaffdbd",
  submitResultTime: "1775681853000",
  payByTime: "1775737949000",
  unlockTime: "1775763149000",
  externalDisputeUnlockTime: "1775784749000",
  inputHash: "3b2d456a720bf5b3e2cc2cebaea9f9a937cd8b4d64267da3271bca937cb56af1",
  Amounts: [
    {
      amount: "470000000000",
      unit: "16a55b2a349361ff88c03788f93e1e966e5d689605d044fef722ddde",
    },
  ],
} as const;

const V2_READY_POLICY_ID =
  "67ab0c92c4ac1610895a1c965ee50aba41a8f1513b15240723b3bd0b";
const V2_READY_CONTRACT_ADDRESS = "addr1_ready_contract";

const validV2MasumiPaymentBody = {
  ...validMasumiPaymentBody,
  agentIdentifier: `${V2_READY_POLICY_ID}${"ab".repeat(29)}000002`,
  PaymentSource: {
    network: "Mainnet",
    policyId: V2_READY_POLICY_ID,
    smartContractAddress: V2_READY_CONTRACT_ADDRESS,
  },
} as const;

interface TaskEventRecord {
  agentName?: string | null;
  id: string;
  taskId: string;
  createdAt: Date;
  updatedAt: Date;
  status: TaskStatus | null;
  comment: string | null;
  authenticationUrl: string | null;
  channel: Channel;
  userId: string | null;
  coworkerId: string | null;
  sokoBotId: string | null;
  cents: bigint | null;
}

interface TransactionMock {
  /** The charge's link (`linkTaskEventCharge`): the only raw statement. */
  $executeRaw?: ReturnType<typeof vi.fn>;
  /** A reopen's lock on its SEO check row (`reviveSeoAnalysisOfReopenedTask`). */
  $queryRaw?: ReturnType<typeof vi.fn>;
  projectSeoAnalysis?: {
    findUnique: ReturnType<typeof vi.fn>;
    update?: ReturnType<typeof vi.fn>;
    updateMany?: ReturnType<typeof vi.fn>;
  };
  taskEvent: {
    create: ReturnType<typeof vi.fn>;
    findUnique?: ReturnType<typeof vi.fn>;
    findFirst?: ReturnType<typeof vi.fn>;
  };
  task: {
    updateMany: ReturnType<typeof vi.fn>;
    findUnique?: ReturnType<typeof vi.fn>;
  };
  taskFile?: {
    upsert?: ReturnType<typeof vi.fn>;
  };
  taskLink?: {
    findMany: ReturnType<typeof vi.fn>;
  };
  workspace?: {
    findUnique: ReturnType<typeof vi.fn>;
  };
  taskParticipant?: {
    findMany: ReturnType<typeof vi.fn>;
    createMany: ReturnType<typeof vi.fn>;
  };
  taskEventMention?: {
    updateMany: ReturnType<typeof vi.fn>;
    createMany: ReturnType<typeof vi.fn>;
  };
}

function createTask(
  overrides: Partial<{
    organizationId: string | null;
    assigneeId: string | null;
    assigneeSokoBotId: string | null;
    assigneeUserId: string | null;
    status: TaskStatus;
    ownerId: string | null;
    creatorUserId: string | null;
    creatorCoworkerId: string | null;
    creatorSokoBotId: string | null;
    workspaceId: string;
    projectId: string | null;
    runAt: Date | null;
    scheduleId: string | null;
    visibility: TaskVisibility;
  }> = {},
) {
  return {
    id: TASK_ID,
    status: TaskStatus.RUNNING,
    assigneeId: COWORKER_ID,
    assigneeSokoBotId: null,
    assigneeUserId: null,
    ownerId: USER_ID,
    creatorUserId: null,
    creatorCoworkerId: null,
    creatorSokoBotId: null,
    workspaceId: "ws_123",
    organizationId: null,
    projectId: null,
    runAt: null,
    scheduleId: null,
    visibility: TaskVisibility.PUBLIC,
    ...overrides,
  };
}

function createTaskEvent(
  overrides: Partial<TaskEventRecord> = {},
): TaskEventRecord {
  return {
    id: "evt_123",
    taskId: TASK_ID,
    createdAt: new Date("2026-02-20T12:00:00.000Z"),
    updatedAt: new Date("2026-02-20T12:00:00.000Z"),
    status: TaskStatus.OUT_OF_CREDITS,
    comment: null,
    authenticationUrl: null,
    channel: Channel.SOKOSUMI,
    userId: null,
    coworkerId: COWORKER_ID,
    sokoBotId: null,
    cents: null,
    ...overrides,
  };
}

function createApp(
  authContext: AuthenticationContext,
  options: { evlog?: boolean; network?: Network } = {},
) {
  const { network } = options;
  const app = new OpenAPIHonoWithAuth();
  if (options.evlog) app.use("*", coreEvlogMiddleware());

  app.use("*", async (c, next) => {
    c.set("requestId", "req_task_events_test");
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
    // A scope the middleware keeps: Preprod itself is off on this layout.
    if (network)
      c.set(
        "networkScope",
        Object.create(testNetworkScope(), { network: { value: network } }),
      );
    return await next();
  });

  mountPostTaskEvents(app);
  return app;
}

function enrichTaskEventRowForResponse(record: TaskEventRecord) {
  return {
    ...record,
    user: record.userId
      ? { id: record.userId, name: "Task user", image: null }
      : null,
    coworker: record.coworkerId
      ? {
          id: record.coworkerId,
          name: "Task coworker",
          image: null,
          slug: "task-coworker",
        }
      : null,
    sokoBot: record.sokoBotId
      ? {
          id: record.sokoBotId,
          name: "Task soko bot",
          avatarSeed: null,
          userId: USER_ID,
          user: { id: USER_ID, name: "Task user", image: null },
        }
      : null,
    transaction: null as { amount: bigint } | null,
  };
}

function mockTransaction(tx: TransactionMock) {
  tx.$executeRaw ??= vi.fn().mockResolvedValue(1);
  tx.$queryRaw ??= vi.fn().mockResolvedValue([]);
  tx.projectSeoAnalysis ??= {
    findUnique: vi.fn().mockResolvedValue(null),
    updateMany: vi.fn().mockResolvedValue({ count: 0 }),
  };
  if (!tx.taskLink) {
    tx.taskLink = {
      findMany: vi.fn().mockResolvedValue([]),
    };
  }

  tx.workspace ??= {
    findUnique: vi.fn().mockResolvedValue(null),
  };
  tx.taskParticipant ??= {
    findMany: vi.fn().mockResolvedValue([]),
    createMany: vi.fn().mockResolvedValue({ count: 0 }),
  };
  tx.taskEventMention ??= {
    updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    createMany: vi.fn().mockResolvedValue({ count: 0 }),
  };

  const innerCreate = tx.taskEvent.create;
  const findUnique = (tx.taskEvent.findUnique ??= vi.fn());
  tx.taskEvent.findFirst ??= vi.fn().mockResolvedValue(null);
  tx.taskEvent.create = vi
    .fn()
    .mockImplementation(async (...args: unknown[]) => {
      expect((args[0] as { data: object }).data).not.toHaveProperty(
        "transactionId",
      );
      const raw = await Promise.resolve(
        (innerCreate as (...a: unknown[]) => unknown)(...args),
      );
      if (raw == null) {
        return raw;
      }
      const created = raw as TaskEventRecord;
      findUnique.mockImplementation(async () => {
        const link = tx.$executeRaw?.mock.calls.find(
          ([, eventId]) => eventId === created.id,
        );
        return {
          ...enrichTaskEventRowForResponse(created),
          charge: link ? { transactionId: link[3] } : null,
        };
      });
      return created;
    });

  prismaTransactionMock.mockImplementation(
    async (callback: (tx: TransactionMock) => unknown) => {
      return await callback(tx);
    },
  );
}

beforeEach(() => {
  enqueueTaskOutputsFromMarkdownMock.mockResolvedValue(undefined);
  prismaTaskFindUniqueMock.mockResolvedValue({
    id: "tsk_123",
    ownerId: "user_123",
    name: "Test task",
    assignee: { name: "Test coworker" },
    project: { name: "Test project" },
    projectId: "proj_123",
    workspaceId: "ws_123",
    user: { notificationsOptIn: true },
  });
  notifyLowBalanceAfterChargeMock.mockResolvedValue(undefined);
  requireAssignedOrganizationSeatMock.mockResolvedValue(undefined);
  verifyMasumiTaskPaymentCatalogMock.mockResolvedValue({
    agentId: "agent_verified_1",
  });
});

beforeEach(async () => {
  const { notifyTaskStatusEvent } = await vi.importActual<
    typeof import("@/helpers/task-notifications")
  >("@/helpers/task-notifications");
  notifyTaskStatusEventMock.mockImplementation(notifyTaskStatusEvent);
});

describe("POST /{id}/events", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    waitUntilCapturedPromises.length = 0;
    sokoBotFindFirstMock.mockResolvedValue(null);
    createNotificationMock.mockResolvedValue({
      notification: { id: "notif_1" },
      created: true,
    });
    publishTaskEventDataMock.mockResolvedValue(undefined);
    // Default: V2 rail purchase-ready (individual tests override to []).
    cardanoV2ReadySourcesMock.mockResolvedValue([
      {
        policyId: V2_READY_POLICY_ID,
        smartContractAddress: V2_READY_CONTRACT_ADDRESS,
      },
    ]);
    requireRatesMock.mockResolvedValue([
      {
        id: "cc_1",
        createdAt: new Date(),
        updatedAt: new Date(),
        unit: "16a55b2a349361ff88c03788f93e1e966e5d689605d044fef722ddde",
        centsPerUnit: 1n,
      },
    ]);
    calculateCentsFromMasumiAmountStringsMock.mockReturnValue(
      convertCreditsToCents(5),
    );
    verifyMasumiTaskPaymentCatalogMock.mockResolvedValue({
      agentId: "agent_verified_1",
    });
    processTaskPaymentClaimMock.mockResolvedValue({
      status: "purchased",
      purchaseId: "pur_task_1",
    });
    projectMemoryRefreshMock.mockResolvedValue({ status: "updated" });
    createTaskPaymentClaimMock.mockResolvedValue("claim-task-1");
    prismaTaskFindUniqueMock.mockResolvedValue({
      id: "tsk_123",
      ownerId: "user_123",
      name: "Test task",
      assignee: { name: "Test coworker" },
      project: { name: "Test project" },
      projectId: "proj_123",
      workspaceId: "ws_123",
      owner: { notificationsOptIn: true },
      events: [],
    });
    prismaTaskEventFindUniqueMock.mockResolvedValue({ createdAt: new Date() });
    prismaTaskFindFirstMock.mockImplementation(
      async (args: {
        select: { participants: { where: { userId: { in: string[] } } } };
      }) => ({
        id: "tsk_123",
        name: "Test task",
        project: { name: "Test project" },
        projectId: "proj_123",
        workspaceId: "ws_123",
        participants: args.select.participants.where.userId.in.map(
          (userId) => ({ userId }),
        ),
      }),
    );
    requireTaskCollaborationMock.mockResolvedValue(createTask());
    requireTaskStatusWriteAccessMock.mockImplementation(
      (vars: unknown, taskId: string, tx?: unknown) =>
        requireTaskCollaborationMock(vars, taskId, tx),
    );
    requireTaskCommentAccessMock.mockResolvedValue(createTask());
  });

  it("allows assigned coworkers to set OUT_OF_CREDITS", async () => {
    const createdEvent = createTaskEvent({
      status: TaskStatus.OUT_OF_CREDITS,
      comment: "Need top-up",
    });
    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn().mockResolvedValue(createdEvent),
      },
      task: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };

    mockTransaction(tx);

    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        status: TaskStatus.OUT_OF_CREDITS,
        comment: "Need top-up",
      }),
    });

    expect(response.status).toBe(201);
    expect(deliverCalendarInvalidationsNowMock).toHaveBeenCalledWith("ws_123");
    expect(tx.taskEvent.create).toHaveBeenCalled();
    expect(tx.task.updateMany).toHaveBeenCalled();
    // No debit, no link.
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });

  it.each([
    ["a comment", { comment: "A note" }],
    ["a status alone", { status: TaskStatus.INPUT_REQUIRED }],
  ])("writes no link for %s", async (_name, body) => {
    const tx: TransactionMock = {
      taskEvent: {
        create: vi
          .fn()
          .mockResolvedValue(createTaskEvent({ status: null, ...body })),
      },
      task: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    };
    mockTransaction(tx);
    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    expect(response.status).toBe(201);
    expect(tx.taskEvent.create).toHaveBeenCalled();
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });

  it("creates an in-app notification for user-meaningful status transitions", async () => {
    const createdEvent = createTaskEvent({
      id: "event_input_required",
      status: TaskStatus.INPUT_REQUIRED,
    });
    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn().mockResolvedValue(createdEvent),
      },
      task: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };

    mockTransaction(tx);

    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        status: TaskStatus.INPUT_REQUIRED,
        comment: "Need input",
      }),
    });

    expect(response.status).toBe(201);
    expect(waitUntilCapturedPromises).toHaveLength(2);
    await waitUntilCapturedPromises[0];

    // A status change takes no credits, so it never checks the balance.
    expect(notifyLowBalanceAfterChargeMock).not.toHaveBeenCalled();
    expect(createNotificationMock).toHaveBeenCalledWith({
      userId: USER_ID,
      workspaceId: "ws_123",
      kind: NotificationKind.TASK,
      referenceId: TASK_ID,
      eventId: "event_input_required",
      messageKey: "Notifications.Task.inputRequired",
      messageParams: {
        coworkerName: "Test coworker",
        taskName: "Test task",
        projectName: "Test project",
      },
      metadata: {
        projectId: "proj_123",
        workspaceId: "ws_123",
      },
    });
  });

  it("returns 409 when the serializable transaction hits a write conflict", async () => {
    prismaTransactionMock.mockRejectedValue(
      Object.assign(new Error("Transaction failed"), { code: "P2034" }),
    );

    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        status: TaskStatus.INPUT_REQUIRED,
        comment: "Need input",
      }),
    });

    expect(response.status).toBe(409);
  });

  it("returns 409 when the pg adapter reports a write conflict", async () => {
    prismaTransactionMock.mockRejectedValue(
      Object.assign(new Error("TransactionWriteConflict"), {
        name: "DriverAdapterError",
      }),
    );

    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        status: TaskStatus.INPUT_REQUIRED,
        comment: "Need input",
      }),
    });

    expect(response.status).toBe(409);
  });

  it("rethrows non-conflict transaction errors as 500", async () => {
    expectConsole("error", "Error: Connection lost");
    prismaTransactionMock.mockRejectedValueOnce(new Error("Connection lost"));

    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        status: TaskStatus.INPUT_REQUIRED,
        comment: "Need input",
      }),
    });

    expect(response.status).toBe(500);
  });

  it("rejects OUT_OF_CREDITS when no agent assignee", async () => {
    requireTaskCollaborationMock.mockResolvedValue(
      createTask({ assigneeId: null }),
    );
    requireTaskStatusWriteAccessMock.mockResolvedValue(
      createTask({ assigneeId: null }),
    );

    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn(),
      },
      task: {
        updateMany: vi.fn(),
      },
    };

    mockTransaction(tx);

    const app = createApp({
      actor: "user",
      userId: USER_ID,
      organizationId: null,
      role: "user",
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        status: TaskStatus.OUT_OF_CREDITS,
      }),
    });

    expect(response.status).toBe(422);
    expect(tx.taskEvent.create).not.toHaveBeenCalled();
    expect(tx.task.updateMany).not.toHaveBeenCalled();
  });

  it.each([
    {
      actor: "user",
      userId: USER_ID,
      organizationId: null,
      role: "user",
    },
    { actor: "coworker", coworkerId: "cow_123", vendorId: "vendor_123" },
    {
      actor: "sokoBot",
      scope: "personal",
      sokoBotId: "bot_123",
      userId: USER_ID,
      workspaceId: "ws_123",
      organizationId: null,
    },
  ] as const)("rejects status CREATED from a $actor", async (authContext) => {
    const tx: TransactionMock = {
      taskEvent: { create: vi.fn() },
      task: { updateMany: vi.fn() },
    };
    mockTransaction(tx);

    const app = createApp(authContext);
    app.onError(errorHandler);

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: TaskStatus.CREATED }),
    });

    expect(response.status).toBe(422);
    expect(tx.taskEvent.create).not.toHaveBeenCalled();
    expect(tx.task.updateMany).not.toHaveBeenCalled();
  });

  it.each([TaskStatus.INPUT_REQUIRED, TaskStatus.APPROVAL_REQUIRED])(
    "rejects %s from a user even when a coworker is assigned",
    async (status) => {
      const tx: TransactionMock = {
        taskEvent: { create: vi.fn() },
        task: { updateMany: vi.fn() },
      };
      mockTransaction(tx);

      const app = createApp({
        actor: "user",
        userId: USER_ID,
        organizationId: null,
        role: "user",
      });
      app.onError(errorHandler);

      const response = await app.request(`http://localhost/${TASK_ID}/events`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });

      expect(response.status).toBe(422);
      const body = await response.json();
      expect(body.kind).toBe(CORE_API_ERROR_KINDS.STATUS_NOT_SELECTABLE);
      expect(tx.taskEvent.create).not.toHaveBeenCalled();
      expect(tx.task.updateMany).not.toHaveBeenCalled();
    },
  );

  it("auto-sets OUT_OF_CREDITS when COMPLETED credits are insufficient", async () => {
    const createdEvent = createTaskEvent({
      status: TaskStatus.OUT_OF_CREDITS,
      cents: convertCreditsToCents(2),
    });
    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn().mockResolvedValue(createdEvent),
      },
      task: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };

    mockTransaction(tx);
    createTaskEventTransactionMock.mockRejectedValue(
      new HTTPException(422, {
        message: "Insufficient balance",
        cause: { kind: CORE_API_ERROR_KINDS.INSUFFICIENT_BALANCE },
      }),
    );

    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        status: TaskStatus.COMPLETED,
        credits: 2,
        comment: "Done but unpaid",
      }),
    });

    expect(response.status).toBe(422);
    const body = await response.json();
    expect(body.kind).toBe(CORE_API_ERROR_KINDS.INSUFFICIENT_BALANCE);
    expect(body.data.status).toBe(TaskStatus.OUT_OF_CREDITS);
    expect(body.data.credits).toBe(2);
    expect(body.attemptedCredits).toBe(2);
    expect(body.requestedStatus).toBe(TaskStatus.COMPLETED);
    expect(createTaskEventTransactionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        cents: convertCreditsToCents(2),
      }),
    );
    expect(tx.taskEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: TaskStatus.OUT_OF_CREDITS,
          comment: "Done but unpaid",
          cents: convertCreditsToCents(2),
          coworkerId: COWORKER_ID,
        }),
      }),
    );
    // The pause event has no debit: no link.
    expect(tx.$executeRaw).not.toHaveBeenCalled();
    expect(tx.task.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { status: TaskStatus.OUT_OF_CREDITS },
      }),
    );
  });

  it("auto-sets OUT_OF_CREDITS when CANCELED credits are insufficient", async () => {
    const createdEvent = createTaskEvent({
      status: TaskStatus.OUT_OF_CREDITS,
      cents: convertCreditsToCents(2),
    });
    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn().mockResolvedValue(createdEvent),
      },
      task: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };

    mockTransaction(tx);
    createTaskEventTransactionMock.mockRejectedValue(
      new HTTPException(422, {
        message: "Insufficient balance",
        cause: { kind: CORE_API_ERROR_KINDS.INSUFFICIENT_BALANCE },
      }),
    );

    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        status: TaskStatus.CANCELED,
        credits: 2,
      }),
    });

    expect(response.status).toBe(422);
    const body = await response.json();
    expect(body.kind).toBe(CORE_API_ERROR_KINDS.INSUFFICIENT_BALANCE);
    expect(body.data.status).toBe(TaskStatus.OUT_OF_CREDITS);
    expect(body.data.credits).toBe(2);
    expect(body.attemptedCredits).toBe(2);
    expect(body.requestedStatus).toBe(TaskStatus.CANCELED);
    expect(tx.taskEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: TaskStatus.OUT_OF_CREDITS,
          cents: convertCreditsToCents(2),
        }),
      }),
    );
  });

  it("auto-sets OUT_OF_CREDITS when masumiPayment charge is insufficient on RUNNING", async () => {
    requireTaskCollaborationMock.mockResolvedValue(
      createTask({ status: TaskStatus.RUNNING }),
    );
    const createdEvent = createTaskEvent({
      status: TaskStatus.OUT_OF_CREDITS,
      cents: convertCreditsToCents(5),
    });
    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn().mockResolvedValue(createdEvent),
      },
      task: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };

    mockTransaction(tx);
    createTaskEventTransactionMock.mockRejectedValue(
      new HTTPException(422, {
        message: "Insufficient balance",
        cause: { kind: CORE_API_ERROR_KINDS.INSUFFICIENT_BALANCE },
      }),
    );

    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        masumiPayment: validMasumiPaymentBody,
      }),
    });

    expect(response.status).toBe(422);
    const body = await response.json();
    expect(body.kind).toBe(CORE_API_ERROR_KINDS.INSUFFICIENT_BALANCE);
    expect(body.data.status).toBe(TaskStatus.OUT_OF_CREDITS);
    expect(body.data.credits).toBe(5);
    expect(body.attemptedCredits).toBe(5);
    expect(body.requestedStatus).toBeNull();
    expect(processTaskPaymentClaimMock).not.toHaveBeenCalled();
    expect(tx.taskEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: TaskStatus.OUT_OF_CREDITS,
          cents: convertCreditsToCents(5),
        }),
      }),
    );
  });

  it("auto-sets OUT_OF_CREDITS when masumiPayment charge is insufficient", async () => {
    const createdEvent = createTaskEvent({
      status: TaskStatus.OUT_OF_CREDITS,
      cents: convertCreditsToCents(5),
    });
    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn().mockResolvedValue(createdEvent),
      },
      task: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };

    mockTransaction(tx);
    createTaskEventTransactionMock.mockRejectedValue(
      new HTTPException(422, {
        message: "Insufficient balance",
        cause: { kind: CORE_API_ERROR_KINDS.INSUFFICIENT_BALANCE },
      }),
    );

    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        status: TaskStatus.COMPLETED,
        masumiPayment: validMasumiPaymentBody,
      }),
    });

    expect(response.status).toBe(422);
    const body = await response.json();
    expect(body.kind).toBe(CORE_API_ERROR_KINDS.INSUFFICIENT_BALANCE);
    expect(body.data.status).toBe(TaskStatus.OUT_OF_CREDITS);
    expect(body.data.credits).toBe(5);
    expect(body.attemptedCredits).toBe(5);
    expect(body.requestedStatus).toBe(TaskStatus.COMPLETED);
    expect(processTaskPaymentClaimMock).not.toHaveBeenCalled();
    expect(tx.taskEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: TaskStatus.OUT_OF_CREDITS,
          cents: convertCreditsToCents(5),
        }),
      }),
    );
  });

  it("still rejects insufficient credits when task is already OUT_OF_CREDITS", async () => {
    requireTaskCollaborationMock.mockResolvedValue(
      createTask({ status: TaskStatus.OUT_OF_CREDITS }),
    );
    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn(),
      },
      task: {
        updateMany: vi.fn(),
      },
    };

    mockTransaction(tx);
    createTaskEventTransactionMock.mockRejectedValue(
      new HTTPException(422, {
        message: "Insufficient balance",
        cause: { kind: CORE_API_ERROR_KINDS.INSUFFICIENT_BALANCE },
      }),
    );

    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        status: TaskStatus.COMPLETED,
        credits: 2,
      }),
    });

    expect(response.status).toBe(422);
    expect(tx.taskEvent.create).not.toHaveBeenCalled();
    expect(tx.task.updateMany).not.toHaveBeenCalled();
  });

  it("tags a charged event with the Network of the request's scope", async () => {
    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn().mockResolvedValue(
          createTaskEvent({
            status: null,
            cents: convertCreditsToCents(2),
          }),
        ),
      },
      task: { updateMany: vi.fn() },
    };
    mockTransaction(tx);
    createTaskEventTransactionMock.mockResolvedValue("txn_first");
    requireTaskCollaborationMock.mockResolvedValue(
      createTask({ status: TaskStatus.RUNNING, organizationId: "org-1" }),
    );
    const app = createApp(
      { actor: "coworker", coworkerId: COWORKER_ID, vendorId: TEST_VENDOR_ID },
      { network: "preprod" },
    );

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credits: 2 }),
    });

    expect(response.status).toBe(201);
    expect(tx.taskEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          network: "preprod",
        }),
      }),
    );
  });

  it("allows multiple sequential credit charges on the same task", async () => {
    const tx: TransactionMock = {
      taskEvent: {
        create: vi
          .fn()
          .mockResolvedValueOnce(
            createTaskEvent({
              status: null,
              cents: convertCreditsToCents(2),
            }),
          )
          .mockResolvedValueOnce(
            createTaskEvent({
              status: null,
              cents: convertCreditsToCents(3),
            }),
          ),
      },
      task: {
        updateMany: vi.fn(),
      },
    };

    mockTransaction(tx);
    createTaskEventTransactionMock
      .mockResolvedValueOnce("txn_first")
      .mockResolvedValueOnce("txn_second");
    requireTaskCollaborationMock.mockResolvedValue(
      createTask({ status: TaskStatus.RUNNING, organizationId: "org-1" }),
    );

    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
    });

    const first = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credits: 2 }),
    });
    const second = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credits: 3 }),
    });

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(createTaskEventTransactionMock).toHaveBeenCalledTimes(2);
    expect(tx.taskEvent.create).toHaveBeenCalledTimes(2);
    expect(tx.task.updateMany).not.toHaveBeenCalled();
    // Each committed charge checks the wallet it came out of, after the
    // response, on the task owner's wallet rather than the caller's.
    expect(waitUntilCapturedPromises).toHaveLength(4);
    await Promise.all(waitUntilCapturedPromises);
    expect(notifyLowBalanceAfterChargeMock).toHaveBeenCalledTimes(2);
    expect(notifyLowBalanceAfterChargeMock).toHaveBeenCalledWith(
      {
        userId: USER_ID,
        organizationId: "org-1",
      },
      expect.objectContaining({ network: "mainnet" }),
    );
  });

  it("auto-sets OUT_OF_CREDITS on credit-only when balance is insufficient mid-run", async () => {
    const createdEvent = createTaskEvent({
      status: TaskStatus.OUT_OF_CREDITS,
      cents: convertCreditsToCents(4),
    });
    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn().mockResolvedValue(createdEvent),
      },
      task: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };

    mockTransaction(tx);
    createTaskEventTransactionMock.mockRejectedValue(
      new HTTPException(422, {
        message: "Insufficient balance",
        cause: { kind: CORE_API_ERROR_KINDS.INSUFFICIENT_BALANCE },
      }),
    );
    requireTaskCollaborationMock.mockResolvedValue(
      createTask({ status: TaskStatus.RUNNING }),
    );

    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credits: 4 }),
    });

    expect(response.status).toBe(422);
    const body = await response.json();
    expect(body.kind).toBe(CORE_API_ERROR_KINDS.INSUFFICIENT_BALANCE);
    expect(body.data.status).toBe(TaskStatus.OUT_OF_CREDITS);
    expect(body.data.credits).toBe(4);
    expect(body.attemptedCredits).toBe(4);
    expect(body.requestedStatus).toBeNull();
    expect(tx.taskEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: TaskStatus.OUT_OF_CREDITS,
          cents: convertCreditsToCents(4),
        }),
      }),
    );
    expect(tx.task.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { status: TaskStatus.OUT_OF_CREDITS },
      }),
    );
  });

  it.each([TaskStatus.FAILED, TaskStatus.COMPLETED, TaskStatus.CANCELED])(
    "rejects insufficient credit-only charges on %s without changing status",
    async (status) => {
      const tx: TransactionMock = {
        taskEvent: {
          create: vi.fn(),
        },
        task: {
          updateMany: vi.fn(),
        },
      };

      mockTransaction(tx);
      createTaskEventTransactionMock.mockRejectedValue(
        new HTTPException(422, {
          message: "Insufficient balance",
          cause: { kind: CORE_API_ERROR_KINDS.INSUFFICIENT_BALANCE },
        }),
      );
      requireTaskCollaborationMock.mockResolvedValue(createTask({ status }));

      const app = createApp({
        actor: "coworker",
        coworkerId: COWORKER_ID,
        vendorId: TEST_VENDOR_ID,
      });

      const response = await app.request(`http://localhost/${TASK_ID}/events`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ credits: 4 }),
      });

      expect(response.status).toBe(422);
      expect(tx.taskEvent.create).not.toHaveBeenCalled();
      expect(tx.task.updateMany).not.toHaveBeenCalled();
    },
  );

  it("reopens COMPLETED → READY for users with a comment", async () => {
    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn().mockResolvedValue(
          createTaskEvent({
            status: TaskStatus.READY,
            comment: "Please continue with the revised brief",
            userId: USER_ID,
            coworkerId: null,
          }),
        ),
      },
      task: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };

    mockTransaction(tx);
    requireTaskCollaborationMock.mockResolvedValue(
      createTask({ status: TaskStatus.COMPLETED }),
    );

    const app = createApp({
      actor: "user",
      userId: USER_ID,
      organizationId: null,
      role: "user",
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        status: TaskStatus.READY,
        comment: "  Please continue with the revised brief  ",
      }),
    });

    expect(response.status).toBe(201);
    expect(tx.taskEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: TaskStatus.READY,
          comment: "Please continue with the revised brief",
        }),
      }),
    );
    expect(tx.task.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { status: TaskStatus.READY },
      }),
    );
  });

  it("reopens CANCELED → READY for users with a comment", async () => {
    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn().mockResolvedValue(
          createTaskEvent({
            status: TaskStatus.READY,
            comment: "Need another pass",
            userId: USER_ID,
            coworkerId: null,
          }),
        ),
      },
      task: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };

    mockTransaction(tx);
    requireTaskCollaborationMock.mockResolvedValue(
      createTask({ status: TaskStatus.CANCELED }),
    );

    const app = createApp({
      actor: "user",
      userId: USER_ID,
      organizationId: null,
      role: "user",
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        status: TaskStatus.READY,
        comment: "Need another pass",
      }),
    });

    expect(response.status).toBe(201);
    expect(tx.task.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { status: TaskStatus.READY },
      }),
    );
  });

  it("rejects user COMPLETED → READY without a comment", async () => {
    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn(),
      },
      task: {
        updateMany: vi.fn(),
      },
    };

    mockTransaction(tx);
    requireTaskCollaborationMock.mockResolvedValue(
      createTask({ status: TaskStatus.COMPLETED }),
    );

    const app = createApp({
      actor: "user",
      userId: USER_ID,
      organizationId: null,
      role: "user",
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        status: TaskStatus.READY,
      }),
    });

    expect(response.status).toBe(422);
    expect(tx.taskEvent.create).not.toHaveBeenCalled();
    expect(tx.task.updateMany).not.toHaveBeenCalled();
  });

  it("rejects user CANCELED → READY without a comment field", async () => {
    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn(),
      },
      task: {
        updateMany: vi.fn(),
      },
    };

    mockTransaction(tx);
    requireTaskCollaborationMock.mockResolvedValue(
      createTask({ status: TaskStatus.CANCELED }),
    );

    const app = createApp({
      actor: "user",
      userId: USER_ID,
      organizationId: null,
      role: "user",
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        status: TaskStatus.READY,
      }),
    });

    expect(response.status).toBe(422);
    expect(tx.taskEvent.create).not.toHaveBeenCalled();
  });

  it("allows user CANCELED → READY with a comment when unset (SOK-868)", async () => {
    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn().mockResolvedValue(
          createTaskEvent({
            status: TaskStatus.READY,
            comment: "Please continue",
            userId: USER_ID,
            coworkerId: null,
          }),
        ),
      },
      task: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };

    mockTransaction(tx);
    requireTaskCollaborationMock.mockResolvedValue(
      createTask({ status: TaskStatus.CANCELED, assigneeId: null }),
    );

    const app = createApp({
      actor: "user",
      userId: USER_ID,
      organizationId: null,
      role: "user",
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        status: TaskStatus.READY,
        comment: "Please continue",
      }),
    });

    expect(response.status).toBe(201);
    expect(tx.taskEvent.create).toHaveBeenCalled();
  });

  it("rejects user CANCELED → READY with whitespace-only comment", async () => {
    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn(),
      },
      task: {
        updateMany: vi.fn(),
      },
    };

    mockTransaction(tx);
    requireTaskCollaborationMock.mockResolvedValue(
      createTask({ status: TaskStatus.CANCELED }),
    );

    const app = createApp({
      actor: "user",
      userId: USER_ID,
      organizationId: null,
      role: "user",
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        status: TaskStatus.READY,
        comment: "   ",
      }),
    });

    expect(response.status).toBe(422);
    expect(tx.taskEvent.create).not.toHaveBeenCalled();
  });

  it("reopens COMPLETED → READY for delegated coworker user-context with a comment", async () => {
    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn().mockResolvedValue(
          createTaskEvent({
            status: TaskStatus.READY,
            comment: "Continue via delegated reopen",
            userId: null,
            coworkerId: COWORKER_ID,
          }),
        ),
      },
      task: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };

    mockTransaction(tx);
    requireTaskCollaborationMock.mockResolvedValue(
      createTask({ status: TaskStatus.COMPLETED }),
    );

    // SOK-631 actor is "user (session / user context)". Delegated coworker
    // keys with context headers use the user transition table + comment gate.
    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
      context: {
        userId: USER_ID,
        organizationId: null,
      },
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        status: TaskStatus.READY,
        comment: "Continue via delegated reopen",
      }),
    });

    expect(response.status).toBe(201);
    expect(tx.taskEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: TaskStatus.READY,
          comment: "Continue via delegated reopen",
          userId: null,
          coworkerId: COWORKER_ID,
        }),
      }),
    );

    const body = await response.json();
    expect(body.data.actor).toEqual({
      type: "coworker",
      id: COWORKER_ID,
      coworker: {
        id: COWORKER_ID,
        name: "Task coworker",
        image: null,
        slug: "task-coworker",
      },
    });
  });

  it("allows agent COMPLETED → READY without a comment", async () => {
    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn().mockResolvedValue(
          createTaskEvent({
            status: TaskStatus.READY,
            comment: null,
          }),
        ),
      },
      task: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };

    mockTransaction(tx);
    requireTaskCollaborationMock.mockResolvedValue(
      createTask({ status: TaskStatus.COMPLETED }),
    );

    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        status: TaskStatus.READY,
      }),
    });

    expect(response.status).toBe(201);
    expect(tx.taskEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: TaskStatus.READY,
        }),
      }),
    );
  });

  it("reopens COMPLETED → RUNNING without credits", async () => {
    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn().mockResolvedValue(
          createTaskEvent({
            status: TaskStatus.RUNNING,
          }),
        ),
      },
      task: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };

    mockTransaction(tx);
    requireTaskCollaborationMock.mockResolvedValue(
      createTask({ status: TaskStatus.COMPLETED }),
    );

    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        status: TaskStatus.RUNNING,
      }),
    });

    expect(response.status).toBe(201);
    expect(createTaskEventTransactionMock).not.toHaveBeenCalled();
    expect(tx.task.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { status: TaskStatus.RUNNING },
      }),
    );
  });

  it("reopens CANCELED → RUNNING with credits", async () => {
    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn().mockResolvedValue(
          createTaskEvent({
            status: TaskStatus.RUNNING,
            cents: convertCreditsToCents(2),
          }),
        ),
      },
      task: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };

    mockTransaction(tx);
    createTaskEventTransactionMock.mockResolvedValue("txn_reopen");
    requireTaskCollaborationMock.mockResolvedValue(
      createTask({ status: TaskStatus.CANCELED }),
    );

    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        status: TaskStatus.RUNNING,
        credits: 2,
      }),
    });

    expect(response.status).toBe(201);
    expect(createTaskEventTransactionMock).toHaveBeenCalled();
    expect(tx.taskEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: TaskStatus.RUNNING,
          cents: convertCreditsToCents(2),
        }),
      }),
    );
  });

  it("charges credits on mid-run status change", async () => {
    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn().mockResolvedValue(
          createTaskEvent({
            status: TaskStatus.RUNNING,
            cents: convertCreditsToCents(2),
          }),
        ),
      },
      task: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };

    mockTransaction(tx);
    createTaskEventTransactionMock.mockResolvedValue("txn_midrun");
    requireTaskCollaborationMock.mockResolvedValue(
      createTask({ status: TaskStatus.READY }),
    );

    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        status: TaskStatus.RUNNING,
        credits: 2,
      }),
    });

    expect(response.status).toBe(201);
    expect(createTaskEventTransactionMock).toHaveBeenCalled();
    expect(tx.taskEvent.create).toHaveBeenCalled();
  });

  it("creates a credit-only event without changing task status", async () => {
    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn().mockResolvedValue(
          createTaskEvent({
            status: null,
            cents: convertCreditsToCents(4),
          }),
        ),
      },
      task: {
        updateMany: vi.fn(),
      },
    };

    mockTransaction(tx);
    createTaskEventTransactionMock.mockResolvedValue("txn_credit_only");

    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        credits: 4,
      }),
    });

    expect(response.status).toBe(201);
    expect(tx.taskEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: null,
          cents: convertCreditsToCents(4),
          coworkerId: COWORKER_ID,
          userId: null,
        }),
      }),
    );
    expect(tx.task.updateMany).not.toHaveBeenCalled();
    // One link for the charge: the scope's table, the event, the scope's
    // Network and the debit.
    expect(tx.$executeRaw?.mock.calls.map(([, ...bound]) => bound)).toEqual([
      [
        testNetworkScope().networkTable("task_event_charge"),
        "evt_123",
        "mainnet",
        "txn_credit_only",
      ],
    ]);
  });

  it("charges credits with the Task's Project", async () => {
    requireTaskCollaborationMock.mockResolvedValue(
      createTask({ projectId: "proj_123" }),
    );
    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn().mockResolvedValue(
          createTaskEvent({
            status: null,
            cents: convertCreditsToCents(4),
          }),
        ),
      },
      task: { updateMany: vi.fn() },
    };
    mockTransaction(tx);
    createTaskEventTransactionMock.mockResolvedValue("txn_project");

    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
    });
    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credits: 4 }),
    });

    expect(response.status).toBe(201);
    expect(createTaskEventTransactionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: USER_ID,
        projectId: "proj_123",
        cents: convertCreditsToCents(4),
      }),
    );
  });

  it("charges credit-only on CANCELED task without changing status", async () => {
    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn().mockResolvedValue(
          createTaskEvent({
            status: null,
            cents: convertCreditsToCents(4),
          }),
        ),
      },
      task: {
        updateMany: vi.fn(),
      },
    };

    mockTransaction(tx);
    createTaskEventTransactionMock.mockResolvedValue(
      "txn_credit_only_canceled",
    );
    requireTaskCollaborationMock.mockResolvedValue(
      createTask({ status: TaskStatus.CANCELED }),
    );

    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        credits: 4,
      }),
    });

    expect(response.status).toBe(201);
    expect(createTaskEventTransactionMock).toHaveBeenCalled();
    expect(tx.taskEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: null,
          cents: convertCreditsToCents(4),
          coworkerId: COWORKER_ID,
          userId: null,
        }),
      }),
    );
    expect(tx.task.updateMany).not.toHaveBeenCalled();
  });

  it("allows FAILED → RUNNING for assigned coworker", async () => {
    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn().mockResolvedValue(
          createTaskEvent({
            status: TaskStatus.RUNNING,
          }),
        ),
      },
      task: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };

    mockTransaction(tx);
    requireTaskCollaborationMock.mockResolvedValue(
      createTask({ status: TaskStatus.FAILED }),
    );

    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        status: TaskStatus.RUNNING,
      }),
    });

    expect(response.status).toBe(201);
    expect(tx.taskEvent.create).toHaveBeenCalled();
  });

  it("rejects credit-only events from non-agent callers", async () => {
    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn(),
      },
      task: {
        updateMany: vi.fn(),
      },
    };

    mockTransaction(tx);

    const app = createApp({
      actor: "user",
      userId: USER_ID,
      organizationId: null,
      role: "user",
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        credits: 5,
      }),
    });

    expect(response.status).toBe(422);
    expect(createTaskEventTransactionMock).not.toHaveBeenCalled();
    expect(tx.taskEvent.create).not.toHaveBeenCalled();
  });

  it("allows zero-credit COMPLETED without charging", async () => {
    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn().mockResolvedValue(
          createTaskEvent({
            status: TaskStatus.COMPLETED,
            cents: null,
          }),
        ),
      },
      task: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };

    mockTransaction(tx);

    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        status: TaskStatus.COMPLETED,
      }),
    });

    expect(response.status).toBe(201);
    expect(createTaskEventTransactionMock).not.toHaveBeenCalled();
    expect(tx.taskEvent.create).toHaveBeenCalled();
  });

  it("stores fixed-price recovery on a completed worker event without a charge transaction", async () => {
    const recovery = {
      version: 1,
      brightData: { succeeded: 1, failed: 0, skipped: 0 },
      archive: { succeeded: 0, failed: 0, skipped: 0 },
      unresolved: 0,
      limitSkipped: 0,
      failures: [],
    };
    const update = vi.fn().mockResolvedValue({});
    const tx: TransactionMock = {
      projectSeoAnalysis: {
        findUnique: vi.fn().mockResolvedValue({
          id: "analysis-1",
          kind: "audit_full",
          request: { price: { kind: "fixed", credits: 750 } },
        }),
        update,
      },
      taskEvent: {
        create: vi
          .fn()
          .mockResolvedValue(createTaskEvent({ status: TaskStatus.COMPLETED })),
      },
      task: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    };
    mockTransaction(tx);
    requireTaskWorkerContextMock.mockResolvedValue(createTask());

    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
    });
    const response = await app.request(
      `http://localhost/${TASK_ID}/events/context-v1`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: TaskStatus.COMPLETED,
          expectedContext: {
            ownerId: USER_ID,
            organizationId: null,
            workspaceId: "00000000-0000-4000-8000-000000000001",
          },
          fullAuditRecovery: recovery,
        }),
      },
    );

    expect(response.status).toBe(201);
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          request: expect.objectContaining({ fullAuditRecovery: recovery }),
        },
      }),
    );
  });

  it("queues a project memory refresh after a project task completes", async () => {
    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn().mockResolvedValue(
          createTaskEvent({
            status: TaskStatus.COMPLETED,
            cents: null,
          }),
        ),
      },
      task: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };

    mockTransaction(tx);
    requireTaskCollaborationMock.mockResolvedValue(
      createTask({ projectId: "proj_123" }),
    );

    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
    });
    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: TaskStatus.COMPLETED }),
    });

    expect(response.status).toBe(201);
    expect(projectMemoryRefreshMock).toHaveBeenCalledWith({
      projectId: "proj_123",
      taskId: TASK_ID,
    });
    await Promise.all(waitUntilCapturedPromises);
  });

  it("charges credits on RUNNING events", async () => {
    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn().mockResolvedValue(
          createTaskEvent({
            status: TaskStatus.RUNNING,
            cents: convertCreditsToCents(2),
          }),
        ),
      },
      task: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };

    mockTransaction(tx);
    createTaskEventTransactionMock.mockResolvedValue("txn_running");
    requireTaskCollaborationMock.mockResolvedValue(
      createTask({
        status: TaskStatus.READY,
      }),
    );

    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        status: TaskStatus.RUNNING,
        credits: 2,
      }),
    });

    expect(response.status).toBe(201);
    expect(createTaskEventTransactionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        cents: convertCreditsToCents(2),
      }),
    );
    expect(tx.taskEvent.create).toHaveBeenCalled();
    expect(tx.task.updateMany).toHaveBeenCalled();
  });

  it("rejects COMPLETED with credits below minimum (rounds to zero)", async () => {
    const tx: TransactionMock = {
      taskEvent: { create: vi.fn() },
      task: { updateMany: vi.fn() },
    };

    mockTransaction(tx);

    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        status: TaskStatus.COMPLETED,
        credits: LIMITS.MIN_CHARGEABLE_CREDITS / 10,
      }),
    });

    expect(response.status).toBe(422);
    expect(createTaskEventTransactionMock).not.toHaveBeenCalled();
    expect(tx.taskEvent.create).not.toHaveBeenCalled();
    expect(tx.task.updateMany).not.toHaveBeenCalled();
  });

  it("creates purchase when coworker charges masumiPayment on RUNNING", async () => {
    requireTaskCollaborationMock.mockResolvedValue(
      createTask({ status: TaskStatus.RUNNING }),
    );

    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn().mockResolvedValue(
          createTaskEvent({
            id: "evt_running_masumi",
            status: null,
            cents: convertCreditsToCents(5),
          }),
        ),
      },
      task: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };

    mockTransaction(tx);
    createTaskEventTransactionMock.mockResolvedValue("txn_masumi_running");

    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        masumiPayment: validMasumiPaymentBody,
      }),
    });

    expect(response.status).toBe(201);
    expect(processTaskPaymentClaimMock).toHaveBeenCalledTimes(1);
    expect(createTaskEventTransactionMock).toHaveBeenCalled();
    expect(createTaskPaymentClaimMock).toHaveBeenCalledWith({
      scope: expect.objectContaining({ network: "mainnet" }),
      blockchainIdentifier: validMasumiPaymentBody.blockchainIdentifier,
      purchasePayload: expect.objectContaining({
        blockchainIdentifier: validMasumiPaymentBody.blockchainIdentifier,
        metadata: JSON.stringify({
          taskId: TASK_ID,
          taskEventId: "evt_running_masumi",
        }),
      }),
      taskEventId: "evt_running_masumi",
      transactionId: "txn_masumi_running",
      agentId: null,
      tx,
    });
    await Promise.all(waitUntilCapturedPromises);
    expect(processTaskPaymentClaimMock).toHaveBeenCalledWith(
      expect.objectContaining({ network: "mainnet" }),
      "claim-task-1",
    );
    expect(tx.task.updateMany).not.toHaveBeenCalled();
  });

  it("lowercases only the claim's dedupe key, not the payload sent to the node", async () => {
    // The (network, blockchainIdentifier) unique index is the duplicate-payment
    // guard. Without normalizing its key, a resubmission differing only in
    // casing would claim a second row and the outbox would place a second
    // purchase for work already paid for. The node still receives the seller's
    // original value, because POST /purchase defines no format for it.
    const mixedCaseIdentifier = "0B00E04c0860A60c61066056281180462d0b12";
    requireTaskCollaborationMock.mockResolvedValue(
      createTask({ status: TaskStatus.RUNNING }),
    );

    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn().mockResolvedValue(
          createTaskEvent({
            id: "evt_running_masumi",
            status: null,
            cents: convertCreditsToCents(5),
          }),
        ),
      },
      task: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };

    mockTransaction(tx);
    createTaskEventTransactionMock.mockResolvedValue("txn_masumi_running");

    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        masumiPayment: {
          ...validMasumiPaymentBody,
          blockchainIdentifier: mixedCaseIdentifier,
        },
      }),
    });

    expect(response.status).toBe(201);
    expect(createTaskPaymentClaimMock).toHaveBeenCalledWith(
      expect.objectContaining({
        blockchainIdentifier: mixedCaseIdentifier.toLowerCase(),
        purchasePayload: expect.objectContaining({
          blockchainIdentifier: mixedCaseIdentifier,
        }),
      }),
    );
  });

  it("accepts charge-only masumiPayment without status change", async () => {
    requireTaskCollaborationMock.mockResolvedValue(
      createTask({ status: TaskStatus.RUNNING }),
    );

    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn().mockResolvedValue(
          createTaskEvent({
            id: "evt_charge_only_masumi",
            status: null,
            cents: convertCreditsToCents(5),
          }),
        ),
      },
      task: {
        updateMany: vi.fn(),
      },
    };

    mockTransaction(tx);
    createTaskEventTransactionMock.mockResolvedValue("txn_charge_only");

    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        masumiPayment: validMasumiPaymentBody,
      }),
    });

    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.data.status).toBeNull();
    expect(processTaskPaymentClaimMock).toHaveBeenCalledTimes(1);
    expect(tx.task.updateMany).not.toHaveBeenCalled();
  });

  it("rejects replaying the same Masumi blockchain identifier", async () => {
    const tx: TransactionMock = {
      taskEvent: {
        create: vi
          .fn()
          .mockResolvedValueOnce(
            createTaskEvent({
              status: null,
              cents: convertCreditsToCents(5),
            }),
          )
          .mockResolvedValueOnce(
            createTaskEvent({
              status: null,
              cents: convertCreditsToCents(5),
            }),
          ),
      },
      task: {
        updateMany: vi.fn(),
      },
    };

    mockTransaction(tx);
    createTaskEventTransactionMock
      .mockResolvedValueOnce("txn_masumi_first")
      .mockResolvedValueOnce("txn_masumi_second");
    createTaskPaymentClaimMock
      .mockResolvedValueOnce("claim-task-first")
      .mockRejectedValueOnce(
        Object.assign(new Error("Unique constraint failed"), {
          code: "P2002",
          meta: { target: ["blockchainIdentifier"] },
        }),
      );
    requireTaskCollaborationMock.mockResolvedValue(
      createTask({ status: TaskStatus.RUNNING }),
    );

    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
    });

    const first = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ masumiPayment: validMasumiPaymentBody }),
    });
    const second = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ masumiPayment: validMasumiPaymentBody }),
    });

    expect(first.status).toBe(201);
    expect(second.status).toBe(409);
    expect(createTaskEventTransactionMock).toHaveBeenCalledTimes(2);
    expect(processTaskPaymentClaimMock).toHaveBeenCalledTimes(1);
    expect(tx.taskEvent.create).toHaveBeenCalledTimes(2);
    expect(tx.task.updateMany).not.toHaveBeenCalled();
  });

  it("allows only one concurrent delivery of the same Masumi payment", async () => {
    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn().mockResolvedValue(
          createTaskEvent({
            status: null,
            cents: convertCreditsToCents(5),
          }),
        ),
      },
      task: { updateMany: vi.fn() },
    };
    mockTransaction(tx);
    createTaskEventTransactionMock.mockResolvedValue("txn_masumi_concurrent");
    createTaskPaymentClaimMock
      .mockResolvedValueOnce("claim-task-concurrent")
      .mockRejectedValueOnce(
        Object.assign(new Error("Unique constraint failed"), {
          code: "P2002",
          meta: { target: ["network", "blockchainIdentifier"] },
        }),
      );
    requireTaskCollaborationMock.mockResolvedValue(
      createTask({ status: TaskStatus.RUNNING }),
    );
    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
    });
    const request = () =>
      app.request(`http://localhost/${TASK_ID}/events`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ masumiPayment: validMasumiPaymentBody }),
      });

    const responses = await Promise.all([request(), request()]);

    expect(responses.map((response) => response.status).sort()).toEqual([
      201, 409,
    ]);
    expect(processTaskPaymentClaimMock).toHaveBeenCalledTimes(1);
  });

  it("rejects a V2 masumiPayment before charging when no ready V2 source is cached", async () => {
    cardanoV2ReadySourcesMock.mockResolvedValue([]);
    const chargeSpy = vi.fn();
    const tx: TransactionMock = {
      taskEvent: {
        create: chargeSpy,
      },
      task: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };
    mockTransaction(tx);

    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        status: TaskStatus.COMPLETED,
        masumiPayment: {
          ...validMasumiPaymentBody,
          paymentSourceType: "Web3CardanoV2",
          supportedPaymentSourceIndex: 2,
        },
      }),
    });

    expect(response.status).toBe(422);
    expect(await response.text()).toContain(
      "Cardano V2 payments are not enabled",
    );
    expect(chargeSpy).not.toHaveBeenCalled();
    expect(processTaskPaymentClaimMock).not.toHaveBeenCalled();
  });

  it("rejects a malformed V2 identifier before charging", async () => {
    const chargeSpy = vi.fn();
    const tx: TransactionMock = {
      taskEvent: {
        create: chargeSpy,
      },
      task: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };
    mockTransaction(tx);

    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        status: TaskStatus.COMPLETED,
        masumiPayment: {
          ...validV2MasumiPaymentBody,
          agentIdentifier: `${V2_READY_POLICY_ID}abcd`,
          paymentSourceType: "Web3CardanoV2",
          supportedPaymentSourceIndex: 2,
        },
      }),
    });

    expect(response.status).toBe(422);
    expect(chargeSpy).not.toHaveBeenCalled();
    expect(processTaskPaymentClaimMock).not.toHaveBeenCalled();
  });

  it("creates purchase when coworker completes with masumiPayment", async () => {
    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn().mockResolvedValue(
          createTaskEvent({
            id: "evt_123",
            status: TaskStatus.COMPLETED,
            cents: null,
          }),
        ),
      },
      task: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };

    mockTransaction(tx);
    createTaskEventTransactionMock.mockResolvedValue("txn_masumi");

    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        status: TaskStatus.COMPLETED,
        masumiPayment: {
          ...validV2MasumiPaymentBody,
          paymentSourceType: "Web3CardanoV2",
          supportedPaymentSourceIndex: 2,
        },
      }),
    });

    expect(response.status).toBe(201);
    expect(processTaskPaymentClaimMock).toHaveBeenCalledTimes(1);
    expect(prismaTransactionMock).toHaveBeenCalledTimes(1);
    expect(requireRatesMock).toHaveBeenCalled();
    expect(calculateCentsFromMasumiAmountStringsMock).toHaveBeenCalledWith(
      validMasumiPaymentBody.Amounts,
      expect.anything(),
    );
    expect(createTaskEventTransactionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        cents: convertCreditsToCents(5),
      }),
    );
    expect(createTaskPaymentClaimMock).toHaveBeenCalledWith(
      expect.objectContaining({
        scope: expect.objectContaining({ network: "mainnet" }),
        purchasePayload: expect.objectContaining({
          blockchainIdentifier: validMasumiPaymentBody.blockchainIdentifier,
          identifierFromPurchaser:
            validMasumiPaymentBody.identifierFromPurchaser,
          Amounts: validMasumiPaymentBody.Amounts,
          paymentSourceType: "Web3CardanoV2",
          supportedPaymentSourceIndex: 2,
          metadata: expect.stringContaining(TASK_ID),
        }),
      }),
    );
    const createPayload = tx.taskEvent.create.mock.calls[0]?.[0] as {
      data: Record<string, unknown>;
    };
    expect(createPayload?.data).not.toHaveProperty("id");
    expect(publishTaskEventDataMock).toHaveBeenCalledTimes(1);
  });

  it("rejects a V2 masumiPayment whose payment source tuple is not purchase-ready", async () => {
    cardanoV2ReadySourcesMock.mockResolvedValue([
      {
        policyId: V2_READY_POLICY_ID,
        smartContractAddress: "addr_test1_other_contract",
      },
    ]);
    const chargeSpy = vi.fn();
    const tx: TransactionMock = {
      taskEvent: {
        create: chargeSpy,
      },
      task: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };
    mockTransaction(tx);

    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        status: TaskStatus.COMPLETED,
        masumiPayment: {
          ...validV2MasumiPaymentBody,
          paymentSourceType: "Web3CardanoV2",
          supportedPaymentSourceIndex: 2,
        },
      }),
    });

    expect(response.status).toBe(422);
    expect(await response.text()).toContain("not purchase-ready");
    expect(chargeSpy).not.toHaveBeenCalled();
    expect(processTaskPaymentClaimMock).not.toHaveBeenCalled();
  });

  it("does not V2-gate a V1 masumiPayment with a bare index and PaymentSource tuple", async () => {
    // PaymentSource predates the V2 gate on this public API; a V1 caller
    // echoing its V1 source tuple must charge as V1 without any readiness
    // consultation (regression guard for the compat break found in review).
    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn().mockResolvedValue(
          createTaskEvent({
            id: "evt_v1_source",
            status: TaskStatus.COMPLETED,
            cents: null,
          }),
        ),
      },
      task: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };
    mockTransaction(tx);
    createTaskEventTransactionMock.mockResolvedValue("txn_masumi_v1");

    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        status: TaskStatus.COMPLETED,
        masumiPayment: {
          ...validMasumiPaymentBody,
          supportedPaymentSourceIndex: 0,
          PaymentSource: {
            network: "Mainnet",
            policyId: validMasumiPaymentBody.agentIdentifier.slice(0, 56),
            smartContractAddress: "addr1_v1_escrow_contract",
          },
        },
      }),
    });

    expect(response.status).toBe(201);
    expect(cardanoV2ReadySourcesMock).not.toHaveBeenCalled();
    expect(processTaskPaymentClaimMock).toHaveBeenCalledTimes(1);
    // The V1 tuple is informational — its address must NOT be forwarded to
    // the node (an unoperated address would fail the purchase post-charge).
    expect(createTaskPaymentClaimMock).toHaveBeenCalledWith(
      expect.objectContaining({
        purchasePayload: expect.objectContaining({
          smartContractAddress: undefined,
          supportedPaymentSourceIndex: undefined,
        }),
      }),
    );
  });

  it("rejects an odd-length hex identifierFromPurchaser before charging", async () => {
    const chargeSpy = vi.fn();
    const tx: TransactionMock = {
      taskEvent: {
        create: chargeSpy,
      },
      task: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };
    mockTransaction(tx);

    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        status: TaskStatus.COMPLETED,
        masumiPayment: {
          ...validMasumiPaymentBody,
          // 15 hex chars: within 14-26 but not whole bytes — the node
          // rejects it, so the schema must too (before any charge).
          identifierFromPurchaser: "aabbccddeeff001",
        },
      }),
    });

    expect(response.status).toBe(422);
    expect(chargeSpy).not.toHaveBeenCalled();
    expect(processTaskPaymentClaimMock).not.toHaveBeenCalled();
  });

  it("rejects an inferred-V2 masumiPayment that omits PaymentSource", async () => {
    const chargeSpy = vi.fn();
    const tx: TransactionMock = {
      taskEvent: {
        create: chargeSpy,
      },
      task: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };
    mockTransaction(tx);

    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
    });

    // No paymentSourceType, index, or PaymentSource — V2 is inferred from the
    // registry policy prefix of the agent identifier alone.
    const { PaymentSource: _paymentSource, ...inferredV2Body } =
      validV2MasumiPaymentBody;
    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        status: TaskStatus.COMPLETED,
        masumiPayment: inferredV2Body,
      }),
    });

    expect(response.status).toBe(422);
    expect(await response.text()).toContain("must include PaymentSource");
    expect(chargeSpy).not.toHaveBeenCalled();
    expect(processTaskPaymentClaimMock).not.toHaveBeenCalled();
  });

  it("still schedules Masumi purchase when notification lookup fails", async () => {
    prismaTaskFindUniqueMock.mockRejectedValueOnce(
      new Error("notification lookup failed"),
    );

    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn().mockResolvedValue(
          createTaskEvent({
            id: "evt_masumi_notify_fail",
            status: TaskStatus.COMPLETED,
            cents: null,
          }),
        ),
      },
      task: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };

    mockTransaction(tx);
    createTaskEventTransactionMock.mockResolvedValue("txn_masumi");

    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        status: TaskStatus.COMPLETED,
        masumiPayment: validMasumiPaymentBody,
      }),
    });

    expect(response.status).toBe(201);
    expect(processTaskPaymentClaimMock).toHaveBeenCalledTimes(1);
    await Promise.all(waitUntilCapturedPromises);
    expect(createNotificationMock).not.toHaveBeenCalled();
  });

  it("caps the retry reason written to stdout", async () => {
    processTaskPaymentClaimMock.mockResolvedValue({
      status: "retry_scheduled",
      reason: "x".repeat(20_000),
    });
    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn().mockResolvedValue(
          createTaskEvent({
            id: "evt_retry",
            status: TaskStatus.COMPLETED,
          }),
        ),
      },
      task: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    };
    mockTransaction(tx);
    createTaskEventTransactionMock.mockResolvedValue("txn_retry");
    const warnings = expectCoreLogWhys(
      "warn",
      "Scheduled a retry of a Masumi task purchase",
      ["The payment node did not accept the purchase yet"],
    );
    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
    });
    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        status: TaskStatus.COMPLETED,
        masumiPayment: validMasumiPaymentBody,
      }),
    });
    expect(response.status).toBe(201);
    await Promise.all(waitUntilCapturedPromises);
    const reason = causeMessage(warnings[0]?.cause) ?? "";
    expect(reason.length).toBeLessThanOrEqual(2_000);
    expect(reason).toContain("[truncated]");
    expect(warnings[0]?.event).toMatchObject({
      operation: "task_masumi_purchase",
      taskId: TASK_ID,
      claimId: "claim-task-1",
    });
  });

  describe("events and background work", () => {
    const coworker: AuthenticationContext = {
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
    };

    function chargedCompletion() {
      mockTransaction({
        taskEvent: {
          create: vi.fn().mockResolvedValue(
            createTaskEvent({
              id: "evt_paid",
              status: TaskStatus.COMPLETED,
            }),
          ),
        },
        task: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      });
      createTaskEventTransactionMock.mockResolvedValue("txn_paid");
      return createApp(coworker, { evlog: true }).request(
        `http://localhost/${TASK_ID}/events`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            status: TaskStatus.COMPLETED,
            masumiPayment: validMasumiPaymentBody,
          }),
        },
      );
    }

    it("runs the purchase, the notices and the balance check as background work, off the request's event", async () => {
      // The real purchase, notices and balance check reach shared code
      // whose `recordCore*` would otherwise find this request still live.
      expectBackgroundProbe("processTaskPaymentClaim");
      expectBackgroundProbe("notifyTaskStatusEvent");
      expectBackgroundProbe("notifyLowBalanceAfterCharge");
      processTaskPaymentClaimMock.mockImplementationOnce(async () => {
        probeBackgroundFailure("processTaskPaymentClaim");
        return { status: "purchased", purchaseId: "pur_paid" };
      });
      notifyTaskStatusEventMock.mockImplementationOnce(async () => {
        probeBackgroundFailure("notifyTaskStatusEvent");
      });
      notifyLowBalanceAfterChargeMock.mockImplementationOnce(async () => {
        probeBackgroundFailure("notifyLowBalanceAfterCharge");
      });

      const response = await chargedCompletion();
      await Promise.all(waitUntilCapturedPromises);

      expect(response.status).toBe(201);
      // The purchase is its own info event; the request's names it scheduled.
      expect(
        coreLogEvents().find((event) => event.purchaseId === "pur_paid"),
      ).toMatchObject({
        operation: "task_masumi_purchase",
        taskEventId: "evt_paid",
      });
      expect(
        coreLogEvents().find((event) => event.taskPurchase !== undefined),
      ).toMatchObject({
        method: "POST",
        taskPurchase: { scheduled: true, taskEventId: "evt_paid" },
      });
    });

    it("logs a purchase processor failure on its own event without the provider's text", async () => {
      const errors = expectCoreLogWhys(
        "error",
        "A Masumi task purchase failed before it finished",
        ["Processing the payment claim threw"],
      );
      // Scheduling the retry writes the payment node's reason; Prisma's
      // validation error quotes the arguments it rejected.
      const validation = new Error(
        "Invalid `prisma.taskPaymentClaim.update()` invocation:\n\n" +
          '{ data: { failureReason: "Wallet of jane@acme.test refused: Quarterly secrets sk_live_51PrivateKeyValue" } }',
      );
      validation.name = "PrismaClientValidationError";
      processTaskPaymentClaimMock.mockRejectedValueOnce(validation);

      const response = await chargedCompletion();
      await Promise.all(waitUntilCapturedPromises);

      expect(response.status).toBe(201);
      expect(errors[0]?.event).toMatchObject({
        operation: "task_masumi_purchase",
        claimId: "claim-task-1",
        failure: { errorName: "PrismaClientValidationError" },
      });
      expect(errors[0]?.event.method).toBeUndefined();
      expect(errors[0]?.cause).toBeUndefined();
      const drained = JSON.stringify(errors[0]?.event);
      expect(drained).not.toContain("Quarterly");
      expect(drained).not.toContain("sk_live");
      expect(drained).not.toContain("refused");
    });

    it("logs a failed project memory refresh without the task's text", async () => {
      const errors = expectCoreLog(
        "error",
        "Could not refresh a project's memory after a task",
      );
      mockTransaction({
        taskEvent: {
          create: vi.fn().mockResolvedValue(
            createTaskEvent({
              status: TaskStatus.COMPLETED,
              cents: null,
            }),
          ),
        },
        task: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      });
      requireTaskCollaborationMock.mockResolvedValue(
        createTask({ projectId: "proj_123" }),
      );
      // The memory is written from the task's text, which a database error
      // can quote.
      projectMemoryRefreshMock.mockRejectedValueOnce(
        new Error('Invalid value for "summary": "Acquire Initech quietly"'),
      );

      const response = await createApp(coworker).request(
        `http://localhost/${TASK_ID}/events`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: TaskStatus.COMPLETED }),
        },
      );
      await Promise.all(waitUntilCapturedPromises);

      expect(response.status).toBe(201);
      expect(errors[0]?.why).toBe(
        "Refreshing the memory from the completed task failed",
      );
      expect(errors[0]?.cause).toBeUndefined();
      expect(errors[0]?.event).toMatchObject({
        operation: "project_memory_refresh",
        projectId: "proj_123",
        taskId: TASK_ID,
        failure: { errorName: "Error" },
      });
      expect(JSON.stringify(errors[0]?.event)).not.toContain("Initech");
    });
  });

  it("returns 201 and publishes when durable processor refunds a permanent failure", async () => {
    processTaskPaymentClaimMock.mockResolvedValue({
      status: "refunded",
      reason: "payment API error",
      compensated: true,
    });

    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn().mockResolvedValue(
          createTaskEvent({
            id: "evt_masumi_fail",
            status: TaskStatus.COMPLETED,
          }),
        ),
      },
      task: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    };

    mockTransaction(tx);
    createTaskEventTransactionMock.mockResolvedValue("txn_fail");

    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        status: TaskStatus.COMPLETED,
        masumiPayment: validMasumiPaymentBody,
      }),
    });

    expect(response.status).toBe(201);
    expect(prismaTransactionMock).toHaveBeenCalledTimes(1);
    expect(tx.taskEvent.create).toHaveBeenCalled();
    expect(createTaskEventTransactionMock).toHaveBeenCalled();
    expect(processTaskPaymentClaimMock).toHaveBeenCalledTimes(1);
    expect(publishTaskEventDataMock).toHaveBeenCalledTimes(1);
    await Promise.all(waitUntilCapturedPromises);
    expect(processTaskPaymentClaimMock).toHaveBeenCalledWith(
      expect.objectContaining({ network: "mainnet" }),
      "claim-task-1",
    );
  });

  it("rejects masumiPayment together with credits", async () => {
    const tx: TransactionMock = {
      taskEvent: { create: vi.fn() },
      task: { updateMany: vi.fn() },
    };

    mockTransaction(tx);

    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        status: TaskStatus.COMPLETED,
        credits: 3,
        masumiPayment: validMasumiPaymentBody,
      }),
    });

    expect(response.status).toBe(422);
    expect(createTaskEventTransactionMock).not.toHaveBeenCalled();
    expect(processTaskPaymentClaimMock).not.toHaveBeenCalled();
    expect(tx.taskEvent.create).not.toHaveBeenCalled();
  });

  it("rejects user COMPLETED with masumiPayment (non-agent gate)", async () => {
    const tx: TransactionMock = {
      taskEvent: { create: vi.fn() },
      task: { updateMany: vi.fn() },
    };

    mockTransaction(tx);

    const app = createApp({
      actor: "user",
      userId: USER_ID,
      organizationId: null,
      role: "user",
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        status: TaskStatus.COMPLETED,
        masumiPayment: validMasumiPaymentBody,
      }),
    });

    expect(response.status).toBe(422);
    expect(createTaskEventTransactionMock).not.toHaveBeenCalled();
    expect(tx.taskEvent.create).not.toHaveBeenCalled();
    expect(processTaskPaymentClaimMock).not.toHaveBeenCalled();
  });

  it("rejects user masumiPayment on a credit-bearing event (non-agent gate)", async () => {
    const tx: TransactionMock = {
      taskEvent: { create: vi.fn() },
      task: { updateMany: vi.fn() },
    };

    mockTransaction(tx);

    const app = createApp({
      actor: "user",
      userId: USER_ID,
      organizationId: null,
      role: "user",
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        status: TaskStatus.RUNNING,
        masumiPayment: validMasumiPaymentBody,
      }),
    });

    expect(response.status).toBe(422);
    expect(createTaskEventTransactionMock).not.toHaveBeenCalled();
    expect(tx.taskEvent.create).not.toHaveBeenCalled();
    expect(processTaskPaymentClaimMock).not.toHaveBeenCalled();
  });

  it("attributes a delegated coworker's comment to the acting coworker only", async () => {
    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn().mockResolvedValue(
          createTaskEvent({
            status: null,
            comment: "On behalf of the user",
            userId: null,
            coworkerId: COWORKER_ID,
          }),
        ),
      },
      task: {
        updateMany: vi.fn(),
      },
    };

    mockTransaction(tx);

    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
      context: {
        userId: USER_ID,
        organizationId: null,
      },
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        comment: "On behalf of the user",
      }),
    });

    expect(response.status).toBe(201);
    expect(tx.taskEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          comment: "On behalf of the user",
          userId: null,
          coworkerId: COWORKER_ID,
        }),
      }),
    );
  });

  it("uses sibling-friendly comment access for delegated coworker comments", async () => {
    const siblingTask = createTask({
      assigneeId: "cow_sibling",
      ownerId: BOB_USER_ID,
    });
    requireTaskCommentAccessMock.mockResolvedValueOnce(siblingTask);

    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn().mockResolvedValue(
          createTaskEvent({
            status: null,
            comment: "Sibling note",
            userId: null,
            coworkerId: COWORKER_ID,
          }),
        ),
      },
      task: {
        updateMany: vi.fn(),
      },
    };

    mockTransaction(tx);

    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: "01960001-0001-7001-8001-000000000001",
      context: {
        userId: USER_ID,
        organizationId: null,
      },
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        comment: "Sibling note",
      }),
    });

    expect(response.status).toBe(201);
    expect(requireTaskCommentAccessMock).toHaveBeenCalledWith(
      expect.objectContaining({
        authContext: expect.objectContaining({
          coworkerId: COWORKER_ID,
        }),
      }),
      TASK_ID,
      expect.any(Object),
    );
    expect(requireTaskCollaborationMock).not.toHaveBeenCalled();
    expect(tx.taskEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          comment: "Sibling note",
          userId: null,
          coworkerId: COWORKER_ID,
        }),
      }),
    );
  });

  it("allows READY → RUNNING for a delegated coworker when assigned", async () => {
    requireTaskCollaborationMock.mockResolvedValue(
      createTask({ status: TaskStatus.READY }),
    );

    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn().mockResolvedValue(
          createTaskEvent({
            status: TaskStatus.RUNNING,
          }),
        ),
      },
      task: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };

    mockTransaction(tx);

    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
      context: {
        userId: USER_ID,
        organizationId: null,
      },
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        status: TaskStatus.RUNNING,
      }),
    });

    expect(response.status).toBe(201);
    expect(tx.taskEvent.create).toHaveBeenCalled();
    expect(tx.task.updateMany).toHaveBeenCalled();
  });

  it("rejects credits from a delegated coworker canceling a task", async () => {
    requireTaskCollaborationMock.mockResolvedValue(
      createTask({ status: TaskStatus.READY, assigneeId: COWORKER_ID }),
    );

    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn(),
      },
      task: {
        updateMany: vi.fn(),
      },
    };

    mockTransaction(tx);

    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: "01960001-0001-7001-8001-000000000001",
      context: {
        userId: USER_ID,
        organizationId: null,
      },
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        status: TaskStatus.CANCELED,
        credits: 5,
      }),
    });

    expect(response.status).toBe(422);
    expect(createTaskEventTransactionMock).not.toHaveBeenCalled();
    expect(tx.taskEvent.create).not.toHaveBeenCalled();
    expect(tx.task.updateMany).not.toHaveBeenCalled();
  });

  it("lets a delegated coworker cancel a task without charging", async () => {
    requireTaskStatusWriteAccessMock.mockResolvedValue(
      createTask({ status: TaskStatus.READY, assigneeId: COWORKER_ID }),
    );

    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn().mockResolvedValue(
          createTaskEvent({
            status: TaskStatus.CANCELED,
            userId: null,
            coworkerId: COWORKER_ID,
          }),
        ),
      },
      task: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };

    mockTransaction(tx);

    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: "01960001-0001-7001-8001-000000000001",
      context: {
        userId: USER_ID,
        organizationId: null,
      },
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        status: TaskStatus.CANCELED,
      }),
    });

    expect(response.status).toBe(201);
    expect(requireTaskStatusWriteAccessMock).toHaveBeenCalled();
    expect(requireTaskCollaborationMock).not.toHaveBeenCalled();
    expect(createTaskEventTransactionMock).not.toHaveBeenCalled();
    expect(tx.taskEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: TaskStatus.CANCELED,
          userId: null,
          coworkerId: COWORKER_ID,
        }),
      }),
    );
  });

  /** SOK-1207. The owner canceled it, so there is nothing to tell them. */
  it.each([
    ["does not notify the owner who canceled their own task", USER_ID, 0],
    ["notifies the owner when the event carries no userId", null, 1],
  ])("%s", async (_title, eventUserId, notificationCount) => {
    requireTaskStatusWriteAccessMock.mockResolvedValue(
      createTask({ status: TaskStatus.RUNNING }),
    );
    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn().mockResolvedValue(
          createTaskEvent({
            status: TaskStatus.CANCELED,
            userId: eventUserId,
          }),
        ),
      },
      task: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };
    mockTransaction(tx);

    const app = createApp({
      actor: "user",
      userId: USER_ID,
      organizationId: "org_123",
      role: "user",
    });
    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: TaskStatus.CANCELED }),
    });

    expect(response.status).toBe(201);
    await Promise.all(waitUntilCapturedPromises);
    expect(
      createNotificationMock.mock.calls.filter(
        ([input]) => input.messageKey === "Notifications.Task.canceled",
      ),
    ).toHaveLength(notificationCount);
  });

  /**
   * The Owner (ADR 0057) is told and gets the live update; a Task without an
   * Owner tells no one.
   */
  it.each([
    ["its Owner", "user_owner"],
    ["nobody when it has no Owner", null],
  ])(
    "sends a canceled Task's notification and live update to %s",
    async (_who, ownerId) => {
      const task = createTask({
        status: TaskStatus.RUNNING,
        ownerId,
      });
      requireTaskStatusWriteAccessMock.mockResolvedValue(task);
      prismaTaskFindUniqueMock.mockResolvedValue({
        ...task,
        name: "Test task",
        assignee: null,
        assigneeSokoBot: null,
        project: null,
        events: [],
      });
      const tx: TransactionMock = {
        taskEvent: {
          create: vi.fn().mockResolvedValue(
            createTaskEvent({
              status: TaskStatus.CANCELED,
              userId: "user_other",
              coworkerId: null,
            }),
          ),
        },
        task: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      };
      mockTransaction(tx);

      const app = createApp({
        actor: "user",
        userId: "user_other",
        organizationId: "org_123",
        role: "user",
      });
      const response = await app.request(`http://localhost/${TASK_ID}/events`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: TaskStatus.CANCELED }),
      });

      expect(response.status).toBe(201);
      await Promise.all(waitUntilCapturedPromises);
      const notified = createNotificationMock.mock.calls
        .filter(([input]) => input.messageKey === "Notifications.Task.canceled")
        .map(([input]) => input.userId);
      const published = publishTaskEventDataMock.mock.calls.map(
        ([input]) => input.userId,
      );
      const expected = ownerId ? [ownerId] : [];
      expect(notified).toEqual(expected);
      expect(published).toEqual(expected);
    },
  );

  it("lets an org workspace member cancel another member's task", async () => {
    requireTaskStatusWriteAccessMock.mockResolvedValue(
      createTask({
        status: TaskStatus.RUNNING,
        ownerId: "user_owner",
        assigneeId: COWORKER_ID,
      }),
    );

    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn().mockResolvedValue(
          createTaskEvent({
            status: TaskStatus.CANCELED,
            userId: "user_member",
            coworkerId: null,
          }),
        ),
      },
      task: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };

    mockTransaction(tx);

    const app = createApp({
      actor: "user",
      userId: "user_member",
      organizationId: "org_123",
      role: "user",
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        status: TaskStatus.CANCELED,
      }),
    });

    expect(response.status).toBe(201);
    expect(requireTaskStatusWriteAccessMock).toHaveBeenCalled();
    expect(requireTaskCollaborationMock).not.toHaveBeenCalled();
    expect(tx.taskEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: TaskStatus.CANCELED,
          userId: "user_member",
          coworkerId: null,
        }),
      }),
    );
    expect(tx.task.updateMany).toHaveBeenCalled();
  });

  it("keeps cancel with credits on collaboration for org peers", async () => {
    requireTaskCollaborationMock.mockResolvedValue(
      createTask({
        status: TaskStatus.RUNNING,
        ownerId: "user_owner",
        assigneeId: null,
      }),
    );

    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn(),
      },
      task: {
        updateMany: vi.fn(),
      },
    };

    mockTransaction(tx);

    const app = createApp({
      actor: "user",
      userId: "user_member",
      organizationId: "org_123",
      role: "user",
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        status: TaskStatus.CANCELED,
        credits: 5,
      }),
    });

    expect(response.status).toBe(422);
    expect(requireTaskStatusWriteAccessMock).toHaveBeenCalled();
    expect(tx.taskEvent.create).not.toHaveBeenCalled();
  });

  it("keeps non-cancel status writes on status-write access for org peers", async () => {
    requireTaskStatusWriteAccessMock.mockRejectedValue(
      new HTTPException(404, { message: "Task not found" }),
    );

    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn(),
      },
      task: {
        updateMany: vi.fn(),
      },
    };

    mockTransaction(tx);

    const app = createApp({
      actor: "user",
      userId: "user_member",
      organizationId: "org_123",
      role: "user",
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        status: TaskStatus.READY,
        comment: "please reopen",
      }),
    });

    expect(response.status).toBe(404);
    expect(requireTaskStatusWriteAccessMock).toHaveBeenCalled();
  });

  it("rejects credits from a user session canceling a task", async () => {
    requireTaskCollaborationMock.mockResolvedValue(
      createTask({ status: TaskStatus.READY, assigneeId: null }),
    );

    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn(),
      },
      task: {
        updateMany: vi.fn(),
      },
    };

    mockTransaction(tx);

    const app = createApp({
      actor: "user",
      userId: USER_ID,
      organizationId: null,
      role: "user",
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        status: TaskStatus.CANCELED,
        credits: 5,
      }),
    });

    expect(response.status).toBe(422);
    expect(requireTaskStatusWriteAccessMock).toHaveBeenCalled();
    expect(createTaskEventTransactionMock).not.toHaveBeenCalled();
    expect(tx.taskEvent.create).not.toHaveBeenCalled();
    expect(tx.task.updateMany).not.toHaveBeenCalled();
  });

  it("seats a person on the task workspace, not the billing organization", async () => {
    requireTaskStatusWriteAccessMock.mockResolvedValue(
      createTask({
        status: TaskStatus.RUNNING,
        ownerId: "user_owner",
        organizationId: null,
        workspaceId: "ws_placed",
      }),
    );
    const findUnique = vi
      .fn()
      .mockResolvedValue({ organizationId: "org_placement" });
    const tx: TransactionMock = {
      taskEvent: { create: vi.fn() },
      task: { updateMany: vi.fn() },
      workspace: { findUnique },
    };
    mockTransaction(tx);
    vi.mocked(requireAssignedOrganizationSeat).mockClear();

    const app = createApp({
      actor: "user",
      userId: "user_member",
      organizationId: "org_billing",
      role: "user",
    });
    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        status: TaskStatus.CANCELED,
        credits: 5,
      }),
    });

    expect(response.status).toBe(422);
    expect(findUnique).toHaveBeenCalledWith({
      where: { id: "ws_placed" },
      select: { organizationId: true },
    });
    expect(requireAssignedOrganizationSeat).toHaveBeenCalledWith(
      "user_member",
      "org_placement",
      expect.anything(),
    );
  });

  it("rejects masumiPayment from a delegated coworker", async () => {
    requireTaskCollaborationMock.mockResolvedValue(
      createTask({ status: TaskStatus.RUNNING, assigneeId: COWORKER_ID }),
    );

    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn(),
      },
      task: {
        updateMany: vi.fn(),
      },
    };

    mockTransaction(tx);

    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
      context: {
        userId: USER_ID,
        organizationId: null,
      },
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        status: TaskStatus.RUNNING,
        masumiPayment: validMasumiPaymentBody,
      }),
    });

    expect(response.status).toBe(422);
    expect(processTaskPaymentClaimMock).not.toHaveBeenCalled();
    expect(createTaskEventTransactionMock).not.toHaveBeenCalled();
    expect(tx.taskEvent.create).not.toHaveBeenCalled();
  });

  it("rejects READY → QUEUED when the task has no Run at", async () => {
    requireTaskCollaborationMock.mockResolvedValue(
      createTask({ status: TaskStatus.READY, runAt: null }),
    );

    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn(),
      },
      task: {
        updateMany: vi.fn(),
      },
    };

    mockTransaction(tx);

    const app = createApp({
      actor: "user",
      userId: USER_ID,
      organizationId: null,
      role: "user",
    });
    app.onError(errorHandler);

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        status: TaskStatus.QUEUED,
      }),
    });

    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      kind: "queued_requires_run_at",
      message: "Set a Run at on the task to move it to Queued",
    });
    expect(tx.taskEvent.create).not.toHaveBeenCalled();
    expect(tx.task.updateMany).not.toHaveBeenCalled();
  });

  it("allows READY → QUEUED when the task has a Run at", async () => {
    requireTaskCollaborationMock.mockResolvedValue(
      createTask({
        status: TaskStatus.READY,
        runAt: new Date("2099-01-01T09:00:00.000Z"),
      }),
    );

    const createdEvent = createTaskEvent({
      status: TaskStatus.QUEUED,
      userId: USER_ID,
      coworkerId: null,
    });
    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn().mockResolvedValue(createdEvent),
      },
      task: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };

    mockTransaction(tx);

    const app = createApp({
      actor: "user",
      userId: USER_ID,
      organizationId: null,
      role: "user",
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        status: TaskStatus.QUEUED,
      }),
    });

    expect(response.status).toBe(201);
    expect(tx.task.updateMany).toHaveBeenCalledWith({
      where: { id: TASK_ID, status: TaskStatus.READY },
      data: { status: TaskStatus.QUEUED },
    });
  });

  it("clears the Run at when canceling a queued task", async () => {
    requireTaskStatusWriteAccessMock.mockResolvedValue(
      createTask({
        status: TaskStatus.QUEUED,
        runAt: new Date("2099-01-05T09:00:00.000Z"),
      }),
    );

    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn().mockResolvedValue(
          createTaskEvent({
            status: TaskStatus.CANCELED,
            userId: USER_ID,
            coworkerId: null,
          }),
        ),
      },
      task: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };

    mockTransaction(tx);

    const app = createApp({
      actor: "user",
      userId: USER_ID,
      organizationId: null,
      role: "user",
    });

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        status: TaskStatus.CANCELED,
      }),
    });

    expect(response.status).toBe(201);
    expect(tx.task.updateMany).toHaveBeenCalledWith({
      where: { id: TASK_ID, status: TaskStatus.QUEUED },
      data: { status: TaskStatus.CANCELED, runAt: null },
    });
  });

  it("clears the Run at when a queued task becomes ready", async () => {
    requireTaskCollaborationMock.mockResolvedValue(
      createTask({
        status: TaskStatus.QUEUED,
        runAt: new Date("2099-01-05T09:00:00.000Z"),
      }),
    );

    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn().mockResolvedValue(
          createTaskEvent({
            status: TaskStatus.READY,
            userId: USER_ID,
            coworkerId: null,
          }),
        ),
      },
      task: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };
    mockTransaction(tx);

    const response = await createApp({
      actor: "user",
      userId: USER_ID,
      organizationId: null,
      role: "user",
    }).request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: TaskStatus.READY }),
    });

    expect(response.status).toBe(201);
    expect(tx.task.updateMany).toHaveBeenCalledWith({
      where: { id: TASK_ID, status: TaskStatus.QUEUED },
      data: { status: TaskStatus.READY, runAt: null },
    });
  });

  describe("Queued Task with a Run at (ADR 0041)", () => {
    const QUEUED_WITH_RUN_AT = {
      status: TaskStatus.QUEUED,
      runAt: new Date("2026-09-10T09:00:00.000Z"),
    };

    function createPersonApp() {
      const app = createApp({
        actor: "user",
        userId: USER_ID,
        organizationId: null,
        role: "user",
      });
      app.onError(errorHandler);
      return app;
    }

    it.each([
      TaskStatus.DRAFT,
      TaskStatus.READY,
      TaskStatus.RUNNING,
      TaskStatus.AWAITING_EXTERNAL,
      TaskStatus.COMPLETED,
    ])("lets a person move it to %s and clears the Run at", async (status) => {
      requireTaskCollaborationMock.mockResolvedValue(
        createTask(QUEUED_WITH_RUN_AT),
      );
      const tx: TransactionMock = {
        taskEvent: {
          create: vi
            .fn()
            .mockResolvedValue(
              createTaskEvent({ status, userId: USER_ID, coworkerId: null }),
            ),
        },
        task: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      };
      mockTransaction(tx);

      const response = await createPersonApp().request(
        `http://localhost/${TASK_ID}/events`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status }),
        },
      );

      expect(response.status).toBe(201);
      expect((await response.json()).data).toMatchObject({ status });
      expect(tx.task.updateMany).toHaveBeenCalledWith({
        where: { id: TASK_ID, status: TaskStatus.QUEUED },
        data: { status, runAt: null },
      });
    });

    it("lets a person cancel it and clears the Run at", async () => {
      requireTaskStatusWriteAccessMock.mockResolvedValue(
        createTask(QUEUED_WITH_RUN_AT),
      );
      const tx: TransactionMock = {
        taskEvent: {
          create: vi.fn().mockResolvedValue(
            createTaskEvent({
              status: TaskStatus.CANCELED,
              userId: USER_ID,
              coworkerId: null,
            }),
          ),
        },
        task: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      };
      mockTransaction(tx);

      const response = await createPersonApp().request(
        `http://localhost/${TASK_ID}/events`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: TaskStatus.CANCELED }),
        },
      );

      expect(response.status).toBe(201);
      expect(tx.task.updateMany).toHaveBeenCalledWith({
        where: { id: TASK_ID, status: TaskStatus.QUEUED },
        data: { status: TaskStatus.CANCELED, runAt: null },
      });
    });

    it.each([undefined, "Claude Code"])(
      "accepts a comment from optional agent %s without touching the Task",
      async (agentName) => {
        requireTaskCommentAccessMock.mockResolvedValue(
          createTask(QUEUED_WITH_RUN_AT),
        );
        const tx: TransactionMock = {
          taskEvent: {
            create: vi.fn().mockResolvedValue(
              createTaskEvent({
                status: null,
                comment: "Queued note",
                agentName: agentName ?? null,
                userId: USER_ID,
                coworkerId: null,
              }),
            ),
          },
          task: { updateMany: vi.fn() },
        };
        mockTransaction(tx);

        const response = await createPersonApp().request(
          `http://localhost/${TASK_ID}/events`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              ...(agentName && { "X-Sokosumi-Agent-Name": agentName }),
            },
            body: JSON.stringify({ comment: "Queued note" }),
          },
        );

        expect(response.status).toBe(201);
        expect(await response.json()).toMatchObject({
          data: {
            agentName: agentName ?? null,
            actor: { type: "user", user: { id: USER_ID } },
          },
        });
        expect(tx.taskEvent.create).toHaveBeenCalledWith({
          data: expect.objectContaining({
            taskId: TASK_ID,
            ...(agentName && { agentName }),
            userId: USER_ID,
            status: null,
            comment: "Queued note",
          }),
        });
        if (!agentName)
          expect(tx.taskEvent.create.mock.calls[0]![0].data).not.toHaveProperty(
            "agentName",
          );
        expect(tx.task.updateMany).not.toHaveBeenCalled();
      },
    );
  });

  it("cancels a Task created by a Task Schedule like any other Task", async () => {
    requireTaskStatusWriteAccessMock.mockResolvedValue(
      createTask({ status: TaskStatus.READY, scheduleId: "sch_123" }),
    );
    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn().mockResolvedValue(
          createTaskEvent({
            status: TaskStatus.CANCELED,
            userId: USER_ID,
            coworkerId: null,
          }),
        ),
      },
      task: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    };
    mockTransaction(tx);

    const app = createApp({
      actor: "user",
      userId: USER_ID,
      organizationId: null,
      role: "user",
    });
    app.onError(errorHandler);

    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: TaskStatus.CANCELED }),
    });

    expect(response.status).toBe(201);
    expect(tx.task.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.task.updateMany).toHaveBeenCalledWith({
      where: { id: TASK_ID, status: TaskStatus.READY },
      data: { status: TaskStatus.CANCELED },
    });
  });

  describe("enqueuing task-output files from comments", () => {
    it("enqueues file-like URLs from comment as PENDING TASK_OUTPUT TaskFile", async () => {
      const tx: TransactionMock = {
        taskEvent: {
          create: vi.fn().mockResolvedValue(
            createTaskEvent({
              id: "evt_123",
              taskId: TASK_ID,
              userId: USER_ID,
              comment:
                "Check out this report: https://elena.serviceplan-agents.com/files/tasks/abc/deliverables/01a019d9",
            }),
          ),
        },
        task: {
          findUnique: vi
            .fn()
            .mockResolvedValue(createTask({ status: TaskStatus.READY })),
          updateMany: vi.fn(),
        },
        taskFile: {
          upsert: vi.fn().mockResolvedValue({}),
        },
      };

      mockTransaction(tx);

      const app = createApp({
        actor: "user",
        userId: USER_ID,
        organizationId: null,
        role: "user",
      });

      const response = await app.request(`http://localhost/${TASK_ID}/events`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          comment:
            "Check out this report: https://elena.serviceplan-agents.com/files/tasks/abc/deliverables/01a019d9",
        }),
      });

      expect(response.status).toBe(201);
      expect(tx.taskEvent.create).toHaveBeenCalled();
      expect(enqueueTaskOutputsFromMarkdownMock).toHaveBeenCalledWith(
        TASK_ID,
        "Check out this report: https://elena.serviceplan-agents.com/files/tasks/abc/deliverables/01a019d9",
        tx,
      );
    });

    it("forwards a comment containing an extensionless deliverables URL", async () => {
      const tx: TransactionMock = {
        taskEvent: {
          create: vi.fn().mockResolvedValue(
            createTaskEvent({
              id: "evt_124",
              taskId: TASK_ID,
              userId: USER_ID,
              comment:
                "File at https://elena.serviceplan-agents.com/files/tasks/abc/deliverables/01a019d9",
            }),
          ),
        },
        task: {
          findUnique: vi
            .fn()
            .mockResolvedValue(createTask({ status: TaskStatus.READY })),
          updateMany: vi.fn(),
        },
        taskFile: {
          upsert: vi.fn().mockResolvedValue({}),
        },
      };

      mockTransaction(tx);

      const app = createApp({
        actor: "user",
        userId: USER_ID,
        organizationId: null,
        role: "user",
      });

      const response = await app.request(`http://localhost/${TASK_ID}/events`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          comment:
            "File at https://elena.serviceplan-agents.com/files/tasks/abc/deliverables/01a019d9",
        }),
      });

      expect(response.status).toBe(201);
      expect(enqueueTaskOutputsFromMarkdownMock).toHaveBeenCalledWith(
        TASK_ID,
        "File at https://elena.serviceplan-agents.com/files/tasks/abc/deliverables/01a019d9",
        tx,
      );
    });

    it("returns 201 without awaiting TaskFile import", async () => {
      const tx: TransactionMock = {
        taskEvent: {
          create: vi.fn().mockResolvedValue(
            createTaskEvent({
              id: "evt_126",
              taskId: TASK_ID,
              userId: USER_ID,
              comment: "https://example.com/file.pdf",
            }),
          ),
        },
        task: {
          findUnique: vi
            .fn()
            .mockResolvedValue(createTask({ status: TaskStatus.READY })),
          updateMany: vi.fn(),
        },
        taskFile: {
          upsert: vi.fn().mockResolvedValue({}),
        },
      };

      mockTransaction(tx);

      const app = createApp({
        actor: "user",
        userId: USER_ID,
        organizationId: null,
        role: "user",
      });

      const response = await app.request(`http://localhost/${TASK_ID}/events`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          comment: "https://example.com/file.pdf",
        }),
      });

      expect(response.status).toBe(201);
      expect(enqueueTaskOutputsFromMarkdownMock).toHaveBeenCalled();
    });

    it("preserves query parameters including signed tokens in comment URLs", async () => {
      const urlWithToken =
        "https://elena.serviceplan-agents.com/files/tasks/abc/deliverables/begin-token2049-booth.pptx?token=test-token&expires=1234567890";
      const tx: TransactionMock = {
        taskEvent: {
          create: vi.fn().mockResolvedValue(
            createTaskEvent({
              id: "evt_query_1",
              taskId: TASK_ID,
              userId: USER_ID,
              comment: `Check this file: ${urlWithToken}`,
            }),
          ),
        },
        task: {
          findUnique: vi
            .fn()
            .mockResolvedValue(createTask({ status: TaskStatus.READY })),
          updateMany: vi.fn(),
        },
        taskFile: {
          upsert: vi.fn().mockResolvedValue({}),
        },
      };

      mockTransaction(tx);

      const app = createApp({
        actor: "user",
        userId: USER_ID,
        organizationId: null,
        role: "user",
      });

      const response = await app.request(`http://localhost/${TASK_ID}/events`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          comment: `Check this file: ${urlWithToken}`,
        }),
      });

      expect(response.status).toBe(201);
      expect(enqueueTaskOutputsFromMarkdownMock).toHaveBeenCalledWith(
        TASK_ID,
        `Check this file: ${urlWithToken}`,
        tx,
      );
    });

    it("forwards a multiline comment containing several bare URLs", async () => {
      const tx: TransactionMock = {
        taskEvent: {
          create: vi.fn().mockResolvedValue(
            createTaskEvent({
              id: "evt_127",
              taskId: TASK_ID,
              userId: USER_ID,
              comment:
                "https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf\nhttps://elena.serviceplan-agents.com/files/tasks/25735e16-0000-0000-0000-000000000001/deliverables/01a019d9-cda2-76f8-902a-d8ce5250ea6f",
            }),
          ),
        },
        task: {
          findUnique: vi
            .fn()
            .mockResolvedValue(createTask({ status: TaskStatus.READY })),
          updateMany: vi.fn(),
        },
        taskFile: {
          upsert: vi.fn().mockResolvedValue({}),
        },
      };

      mockTransaction(tx);

      const app = createApp({
        actor: "user",
        userId: USER_ID,
        organizationId: null,
        role: "user",
      });

      const response = await app.request(`http://localhost/${TASK_ID}/events`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          comment:
            "https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf\nhttps://elena.serviceplan-agents.com/files/tasks/25735e16-0000-0000-0000-000000000001/deliverables/01a019d9-cda2-76f8-902a-d8ce5250ea6f",
        }),
      });

      expect(response.status).toBe(201);
      expect(tx.taskEvent.create).toHaveBeenCalled();
      expect(enqueueTaskOutputsFromMarkdownMock).toHaveBeenCalledWith(
        TASK_ID,
        "https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf\nhttps://elena.serviceplan-agents.com/files/tasks/25735e16-0000-0000-0000-000000000001/deliverables/01a019d9-cda2-76f8-902a-d8ce5250ea6f",
        tx,
      );
    });
  });

  it("adds a mentioned workspace member and notifies only that new participant", async () => {
    const tx: TransactionMock = {
      taskEvent: {
        create: vi
          .fn()
          .mockResolvedValue(createTaskEvent({ comment: "hi", status: null })),
      },
      task: { updateMany: vi.fn() },
      workspace: {
        findUnique: vi.fn().mockResolvedValue({
          user: null,
          organization: {
            members: [
              { user: { id: "user_alice", name: "Alice" } },
              { user: { id: "user_bob", name: "Bob" } },
            ],
          },
        }),
      },
      taskParticipant: {
        findMany: vi.fn().mockResolvedValue([{ userId: "user_bob" }]),
        createMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };
    mockTransaction(tx);

    const app = createApp({
      actor: "user",
      userId: USER_ID,
      organizationId: "org_123",
      role: "user",
    });
    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        comment: "Please look @user_alice @user_outside @all",
        mentionedUserIds: ["user_alice", "user_stranger"],
      }),
    });

    expect(response.status).toBe(201);
    expect(tx.taskParticipant?.createMany).toHaveBeenCalledWith({
      data: [{ taskId: TASK_ID, userId: "user_alice" }],
      skipDuplicates: true,
    });
    // The comment answers the author's open mentions on this Task, and
    // records a mention of every member it names, on the stored event.
    expect(tx.taskEventMention?.updateMany).toHaveBeenCalledExactlyOnceWith({
      where: { taskId: TASK_ID, userId: USER_ID, answeredAt: null },
      data: { answeredAt: expect.any(Date) },
    });
    const storedEvent = await tx.taskEvent.create.mock.results[0]?.value;
    expect(tx.taskEventMention?.createMany).toHaveBeenCalledExactlyOnceWith({
      data: [
        { taskId: TASK_ID, taskEventId: storedEvent.id, userId: "user_alice" },
      ],
      skipDuplicates: true,
    });
    await Promise.all(waitUntilCapturedPromises);
    expect(createNotificationMock).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user_alice",
        kind: NotificationKind.TASK,
        referenceId: TASK_ID,
        messageKey: "Notifications.Task.participantAdded",
      }),
    );
    expect(createNotificationMock).toHaveBeenCalledTimes(1);
  });

  it("does not add or notify mentioned teammates on a PRIVATE task", async () => {
    requireTaskCommentAccessMock.mockResolvedValue(
      createTask({ visibility: TaskVisibility.PRIVATE }),
    );
    const tx: TransactionMock = {
      taskEvent: {
        create: vi
          .fn()
          .mockResolvedValue(createTaskEvent({ comment: "hi", status: null })),
      },
      task: { updateMany: vi.fn() },
      workspace: {
        findUnique: vi.fn().mockResolvedValue({
          user: null,
          organization: {
            members: [
              { user: { id: "user_alice", name: "Alice" } },
              { user: { id: USER_ID, name: "Owner" } },
            ],
          },
        }),
      },
      taskParticipant: {
        findMany: vi.fn().mockResolvedValue([]),
        createMany: vi.fn(),
      },
    };
    mockTransaction(tx);

    const app = createApp({
      actor: "user",
      userId: USER_ID,
      organizationId: "org_123",
      role: "user",
    });
    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        comment: "Secret @user_alice",
        mentionedUserIds: ["user_alice"],
      }),
    });

    expect(response.status).toBe(201);
    expect(tx.taskParticipant?.createMany).not.toHaveBeenCalled();
    await Promise.all(waitUntilCapturedPromises);
    expect(createNotificationMock).not.toHaveBeenCalled();
  });

  it("writes the mention before the settle notification on the same event", async () => {
    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn().mockResolvedValue(
          createTaskEvent({
            comment: "done @user_alice",
            status: TaskStatus.COMPLETED,
          }),
        ),
      },
      task: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      workspace: {
        findUnique: vi.fn().mockResolvedValue({
          user: null,
          organization: {
            members: [{ user: { id: "user_alice", name: "Alice" } }],
          },
        }),
      },
      taskParticipant: {
        findMany: vi.fn().mockResolvedValue([]),
        createMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };
    mockTransaction(tx);
    const keys: string[] = [];
    createNotificationMock.mockImplementation(
      async (input: { messageKey: string }) => {
        keys.push(input.messageKey);
        return {};
      },
    );

    const app = createApp({
      actor: "user",
      userId: USER_ID,
      organizationId: "org_123",
      role: "user",
    });
    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        status: TaskStatus.COMPLETED,
        comment: "done @user_alice",
      }),
    });

    expect(response.status).toBe(201);
    await Promise.all(waitUntilCapturedPromises);
    expect(keys[0]).toBe("Notifications.Task.participantAdded");
    expect(keys).toContain("Notifications.Task.completed");
  });

  it("adds the owner and human assignee when mentioned, not the comment author", async () => {
    const tx: TransactionMock = {
      taskEvent: {
        create: vi
          .fn()
          .mockResolvedValue(createTaskEvent({ comment: "hi", status: null })),
      },
      task: { updateMany: vi.fn() },
      workspace: {
        findUnique: vi.fn().mockResolvedValue({
          user: null,
          organization: {
            members: [
              { user: { id: USER_ID, name: "Author" } },
              { user: { id: "user_owner", name: "Owner" } },
              { user: { id: "user_assignee", name: "Assignee" } },
            ],
          },
        }),
      },
      taskParticipant: {
        findMany: vi.fn().mockResolvedValue([]),
        createMany: vi.fn().mockResolvedValue({ count: 2 }),
      },
    };
    mockTransaction(tx);

    const app = createApp({
      actor: "user",
      userId: USER_ID,
      organizationId: "org_123",
      role: "user",
    });
    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        comment: `See @${USER_ID} @user_owner @user_assignee @cow_123`,
        mentionedUserIds: ["cow_123"],
      }),
    });

    expect(response.status).toBe(201);
    expect(tx.taskParticipant?.createMany).toHaveBeenCalledWith({
      data: [
        { taskId: TASK_ID, userId: "user_owner" },
        { taskId: TASK_ID, userId: "user_assignee" },
      ],
      skipDuplicates: true,
    });
  });

  it("does not insert or notify when every mention is already a participant", async () => {
    const tx: TransactionMock = {
      taskEvent: {
        create: vi
          .fn()
          .mockResolvedValue(createTaskEvent({ comment: "hi", status: null })),
      },
      task: { updateMany: vi.fn() },
      workspace: {
        findUnique: vi.fn().mockResolvedValue({
          user: null,
          organization: {
            members: [{ user: { id: "user_bob", name: "Bob" } }],
          },
        }),
      },
      taskParticipant: {
        findMany: vi.fn().mockResolvedValue([{ userId: "user_bob" }]),
        createMany: vi.fn(),
      },
    };
    mockTransaction(tx);

    const app = createApp({
      actor: "user",
      userId: USER_ID,
      organizationId: "org_123",
      role: "user",
    });
    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        comment: "Again @user_bob",
        mentionedUserIds: ["user_bob"],
      }),
    });

    expect(response.status).toBe(201);
    expect(tx.taskParticipant?.createMany).not.toHaveBeenCalled();
    await Promise.all(waitUntilCapturedPromises);
    expect(createNotificationMock).not.toHaveBeenCalled();
  });

  it("lets a coworker comment add a workspace member", async () => {
    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn().mockResolvedValue(
          createTaskEvent({
            comment: "hi",
            status: null,
            userId: null,
            coworkerId: COWORKER_ID,
          }),
        ),
      },
      task: { updateMany: vi.fn() },
      workspace: {
        findUnique: vi.fn().mockResolvedValue({
          user: null,
          organization: {
            members: [{ user: { id: "user_alice", name: "Alice" } }],
          },
        }),
      },
      taskParticipant: {
        findMany: vi.fn().mockResolvedValue([]),
        createMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };
    mockTransaction(tx);

    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
    });
    const response = await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        comment: "Please look @user_alice",
      }),
    });

    expect(response.status).toBe(201);
    // A coworker is not a person: its comment answers nobody's mention.
    expect(tx.taskEventMention?.updateMany).not.toHaveBeenCalled();
    expect(tx.taskParticipant?.createMany).toHaveBeenCalledWith({
      data: [{ taskId: TASK_ID, userId: "user_alice" }],
      skipDuplicates: true,
    });
  });
});

describe("POST /{id}/events charges the Owner (ADR 0057)", () => {
  const ORGANIZATION_ID = "org_charges";

  beforeEach(() => {
    vi.clearAllMocks();
    waitUntilCapturedPromises.length = 0;
    createTaskEventTransactionMock.mockResolvedValue("txn_owner");
  });

  async function chargeCredits(task: ReturnType<typeof createTask>) {
    requireTaskCollaborationMock.mockResolvedValue(task);
    requireTaskStatusWriteAccessMock.mockResolvedValue(task);
    const tx: TransactionMock = {
      taskEvent: {
        create: vi.fn().mockResolvedValue(
          createTaskEvent({
            status: TaskStatus.RUNNING,
            cents: convertCreditsToCents(2),
          }),
        ),
      },
      task: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    };
    mockTransaction(tx);

    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
    });
    return await app.request(`http://localhost/${TASK_ID}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: TaskStatus.RUNNING, credits: 2 }),
    });
  }

  it.each([
    { madeBy: "a person", columns: { creatorUserId: "user_owner" } },
    {
      madeBy: "a Coworker for a person",
      columns: { creatorCoworkerId: COWORKER_ID },
    },
    {
      madeBy: "a Soko Bot for a person",
      columns: { creatorSokoBotId: "bot_123" },
    },
  ])(
    "charges public work made by $madeBy to its Owner and checks their Seat",
    async ({ columns }) => {
      const owner = "user_owner";
      const response = await chargeCredits(
        createTask({
          status: TaskStatus.READY,
          organizationId: ORGANIZATION_ID,
          ownerId: owner,
          ...columns,
        }),
      );

      expect(response.status).toBe(201);
      expect(requireAssignedOrganizationSeat).toHaveBeenCalledWith(
        owner,
        ORGANIZATION_ID,
        expect.anything(),
      );
      expect(createTaskEventTransactionMock).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: owner,
          organizationId: ORGANIZATION_ID,
          cents: convertCreditsToCents(2),
        }),
      );
      expect(notifyLowBalanceAfterChargeMock).toHaveBeenCalledWith(
        {
          userId: owner,
          organizationId: ORGANIZATION_ID,
        },
        expect.objectContaining({ network: "mainnet" }),
      );
    },
  );

  it("charges private work to its Owner", async () => {
    const response = await chargeCredits(
      createTask({
        status: TaskStatus.READY,
        organizationId: ORGANIZATION_ID,
        visibility: TaskVisibility.PRIVATE,
        ownerId: "user_owner",
        creatorSokoBotId: "bot_123",
      }),
    );

    expect(response.status).toBe(201);
    expect(createTaskEventTransactionMock).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user_owner" }),
    );
  });

  it("charges a Task without an Owner to the Organization pool with no member and no Seat check", async () => {
    const response = await chargeCredits(
      createTask({
        status: TaskStatus.READY,
        organizationId: ORGANIZATION_ID,
        ownerId: null,
        creatorSokoBotId: "bot_123",
      }),
    );

    expect(response.status).toBe(201);
    expect(requireAssignedOrganizationSeat).not.toHaveBeenCalled();
    expect(createTaskEventTransactionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: null,
        organizationId: ORGANIZATION_ID,
      }),
    );
    expect(notifyLowBalanceAfterChargeMock).toHaveBeenCalledWith(
      {
        userId: null,
        organizationId: ORGANIZATION_ID,
      },
      expect.objectContaining({ network: "mainnet" }),
    );
  });

  it("refuses a Task Schedule Run's charge when its Owner lost their Seat", async () => {
    vi.mocked(requireAssignedOrganizationSeat).mockImplementationOnce(
      async (userId) => {
        if (userId === "user_unseated") {
          throw forbidden(
            "An assigned seat is required to use this organization",
            {
              kind: CORE_API_ERROR_KINDS.ORGANIZATION_SEAT_REQUIRED,
            },
          );
        }
      },
    );

    const response = await chargeCredits(
      createTask({
        status: TaskStatus.READY,
        organizationId: ORGANIZATION_ID,
        scheduleId: "sched_123",
        ownerId: "user_unseated",
        creatorUserId: "user_unseated",
      }),
    );

    expect(response.status).toBe(403);
    expect(createTaskEventTransactionMock).not.toHaveBeenCalled();
  });
});

describe("POST /{id}/events expectedStatus precondition", () => {
  const EXPECTED_CONTEXT = {
    ownerId: USER_ID,
    organizationId: null,
    workspaceId: "00000000-0000-4000-8000-000000000001",
  } as const;

  beforeEach(() => {
    vi.clearAllMocks();
    waitUntilCapturedPromises.length = 0;
    createTaskEventTransactionMock.mockResolvedValue("txn_expected_status");
  });

  function createCoworkerApp() {
    const app = createApp({
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
    });
    app.onError(errorHandler);
    return app;
  }

  it("commits with guarded status update when expectedStatus matches on standard route", async () => {
    const task = createTask({ status: TaskStatus.RUNNING });
    requireTaskStatusWriteAccessMock.mockResolvedValue(task);
    const queryRaw = vi.fn().mockResolvedValue([{ id: TASK_ID }]);
    const tx: TransactionMock = {
      $queryRaw: queryRaw,
      taskEvent: {
        create: vi.fn().mockResolvedValue(
          createTaskEvent({
            status: TaskStatus.FAILED,
            comment: "Failed cleanly",
          }),
        ),
      },
      task: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    };
    mockTransaction(tx);

    const response = await createCoworkerApp().request(
      `http://localhost/${TASK_ID}/events`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: TaskStatus.FAILED,
          expectedStatus: TaskStatus.RUNNING,
          comment: "Failed cleanly",
        }),
      },
    );

    expect(response.status).toBe(201);
    expect(queryRaw).not.toHaveBeenCalled();
    expect(tx.task.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: TASK_ID, status: TaskStatus.RUNNING },
      }),
    );
  });

  it.each([TaskStatus.COMPLETED, TaskStatus.CANCELED])(
    "returns 409 task_status_conflict without charging or writing when task already moved to %s",
    async (actualStatus) => {
      const task = createTask({ status: actualStatus });
      requireTaskStatusWriteAccessMock.mockResolvedValue(task);
      const tx: TransactionMock = {
        $queryRaw: vi.fn().mockResolvedValue([{ id: TASK_ID }]),
        taskEvent: { create: vi.fn() },
        task: { updateMany: vi.fn() },
      };
      mockTransaction(tx);

      const response = await createCoworkerApp().request(
        `http://localhost/${TASK_ID}/events`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            status: TaskStatus.FAILED,
            expectedStatus: TaskStatus.RUNNING,
            credits: 5,
            comment: "Late failure",
          }),
        },
      );

      expect(response.status).toBe(409);
      const payload = (await response.json()) as { kind?: string };
      expect(payload.kind).toBe(CORE_API_ERROR_KINDS.TASK_STATUS_CONFLICT);
      expect(createTaskEventTransactionMock).not.toHaveBeenCalled();
      expect(tx.taskEvent.create).not.toHaveBeenCalled();
      expect(tx.task.updateMany).not.toHaveBeenCalled();
    },
  );

  it("rejects context-v1 with 409 task_status_conflict without re-locking or charging", async () => {
    const task = createTask({ status: TaskStatus.COMPLETED });
    requireTaskWorkerContextMock.mockResolvedValue(task);
    requireTaskStatusWriteAccessMock.mockResolvedValue(task);
    const queryRaw = vi.fn().mockResolvedValue([]);
    const tx: TransactionMock = {
      $queryRaw: queryRaw,
      taskEvent: { create: vi.fn() },
      task: { updateMany: vi.fn() },
    };
    mockTransaction(tx);

    const response = await createCoworkerApp().request(
      `http://localhost/${TASK_ID}/events/context-v1`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: TaskStatus.FAILED,
          expectedStatus: TaskStatus.RUNNING,
          expectedContext: EXPECTED_CONTEXT,
          comment: "Late gate failure",
        }),
      },
    );

    expect(response.status).toBe(409);
    const payload = (await response.json()) as { kind?: string };
    expect(payload.kind).toBe(CORE_API_ERROR_KINDS.TASK_STATUS_CONFLICT);
    expect(queryRaw).not.toHaveBeenCalled();
    expect(createTaskEventTransactionMock).not.toHaveBeenCalled();
    expect(tx.taskEvent.create).not.toHaveBeenCalled();
  });

  it("rejects seo-settlement-v1 with 409 task_status_conflict before audit settlement or charge", async () => {
    const task = createTask({ status: TaskStatus.FAILED });
    requireTaskWorkerContextMock.mockResolvedValue(task);
    requireTaskStatusWriteAccessMock.mockResolvedValue(task);
    const findAnalysis = vi.fn();
    const tx: TransactionMock = {
      projectSeoAnalysis: { findUnique: findAnalysis },
      taskEvent: { create: vi.fn() },
      task: { updateMany: vi.fn() },
    };
    mockTransaction(tx);

    const response = await createCoworkerApp().request(
      `http://localhost/${TASK_ID}/events/seo-settlement-v1`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: TaskStatus.COMPLETED,
          expectedStatus: TaskStatus.RUNNING,
          credits: 750,
          expectedContext: EXPECTED_CONTEXT,
          fullAuditCost: {
            version: 1,
            gatewayMicroUsd: 100,
            directModelMicroUsd: 0,
            dataForSeoMicroUsd: 200,
            otherApiMicroUsd: 0,
          },
        }),
      },
    );

    expect(response.status).toBe(409);
    const payload = (await response.json()) as { kind?: string };
    expect(payload.kind).toBe(CORE_API_ERROR_KINDS.TASK_STATUS_CONFLICT);
    expect(findAnalysis).not.toHaveBeenCalled();
    expect(createTaskEventTransactionMock).not.toHaveBeenCalled();
    expect(tx.taskEvent.create).not.toHaveBeenCalled();
  });

  it("rejects comment-only events when expectedStatus does not match and locks when it matches", async () => {
    const canceledTask = createTask({ status: TaskStatus.CANCELED });
    requireTaskCommentAccessMock.mockResolvedValueOnce(canceledTask);
    const mismatchQueryRaw = vi.fn().mockResolvedValue([{ id: TASK_ID }]);
    const mismatchTx: TransactionMock = {
      $queryRaw: mismatchQueryRaw,
      taskEvent: { create: vi.fn() },
      task: { updateMany: vi.fn() },
    };
    mockTransaction(mismatchTx);

    const mismatch = await createCoworkerApp().request(
      `http://localhost/${TASK_ID}/events`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          comment: "Progress update",
          expectedStatus: TaskStatus.RUNNING,
        }),
      },
    );

    expect(mismatch.status).toBe(409);
    const payload = (await mismatch.json()) as { kind?: string };
    expect(payload.kind).toBe(CORE_API_ERROR_KINDS.TASK_STATUS_CONFLICT);
    expect(mismatchQueryRaw).not.toHaveBeenCalled();
    expect(mismatchTx.taskEvent.create).not.toHaveBeenCalled();

    const runningTask = createTask({ status: TaskStatus.RUNNING });
    requireTaskCommentAccessMock.mockResolvedValueOnce(runningTask);
    const matchQueryRaw = vi.fn().mockResolvedValue([{ id: TASK_ID }]);
    const matchTx: TransactionMock = {
      $queryRaw: matchQueryRaw,
      taskEvent: {
        create: vi.fn().mockResolvedValue(
          createTaskEvent({
            status: null,
            comment: "Progress update",
          }),
        ),
      },
      task: { updateMany: vi.fn() },
    };
    mockTransaction(matchTx);

    const match = await createCoworkerApp().request(
      `http://localhost/${TASK_ID}/events`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          comment: "Progress update",
          expectedStatus: TaskStatus.RUNNING,
        }),
      },
    );

    expect(match.status).toBe(201);
    expect(matchQueryRaw).toHaveBeenCalledTimes(1);
    expect(matchTx.taskEvent.create).toHaveBeenCalledTimes(1);
  });

  it("retries comment-only expectedStatus on NOWAIT 55P03 contention and returns 409 after concurrent status move", async () => {
    requireTaskCommentAccessMock
      .mockResolvedValueOnce(createTask({ status: TaskStatus.OUT_OF_CREDITS }))
      .mockResolvedValueOnce(
        createTask({ status: TaskStatus.CREDITS_TOPPED_UP }),
      );
    const lockContention = Object.assign(
      new Error('could not obtain lock on row in relation "task"'),
      { code: "55P03" },
    );
    const queryRaw = vi.fn().mockRejectedValueOnce(lockContention);
    const tx: TransactionMock = {
      $queryRaw: queryRaw,
      taskEvent: {
        create: vi.fn().mockResolvedValue(
          createTaskEvent({
            status: null,
            comment: "Still waiting",
          }),
        ),
      },
      task: { updateMany: vi.fn() },
    };
    mockTransaction(tx);

    const response = await createCoworkerApp().request(
      `http://localhost/${TASK_ID}/events`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          comment: "Still waiting",
          expectedStatus: TaskStatus.OUT_OF_CREDITS,
        }),
      },
    );

    expect(response.status).toBe(409);
    const payload = (await response.json()) as { kind?: string };
    expect(payload.kind).toBe(CORE_API_ERROR_KINDS.TASK_STATUS_CONFLICT);
    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(prismaTransactionMock).toHaveBeenCalledTimes(2);
  });

  it("returns 403 before locking or checking expectedStatus for unauthorized callers", async () => {
    requireTaskStatusWriteAccessMock.mockRejectedValue(
      forbidden("Not assigned to this task"),
    );
    const queryRaw = vi.fn();
    const tx: TransactionMock = {
      $queryRaw: queryRaw,
      taskEvent: { create: vi.fn() },
      task: { updateMany: vi.fn() },
    };
    mockTransaction(tx);

    const response = await createCoworkerApp().request(
      `http://localhost/${TASK_ID}/events`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: TaskStatus.FAILED,
          expectedStatus: TaskStatus.RUNNING,
        }),
      },
    );

    expect(response.status).toBe(403);
    expect(queryRaw).not.toHaveBeenCalled();
    expect(tx.taskEvent.create).not.toHaveBeenCalled();
  });
});
