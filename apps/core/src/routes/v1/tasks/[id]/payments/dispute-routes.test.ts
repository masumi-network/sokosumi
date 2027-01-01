import { TaskPaymentClaimStatus } from "@sokosumi/database";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getWebAppBaseUrl } from "@/config/env";
import { errorHandler } from "@/helpers/error-handler.js";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import type {
  AuthenticationContext,
  UserAuthenticationContext,
} from "@/middleware/auth";
import { testNetworkScope } from "@/test-fixtures/network-scope";
import {
  agentCredentials,
  expectPersonApprovalRequired,
} from "@/test-fixtures/person-approval";

const {
  requestRefundMock,
  pauseCoworkerGrantMock,
  requireWorkspaceConsentAccessMock,
  resolveBillingWorkspaceIdMock,
  isWorkspaceAdminForWorkspaceMock,
  isWorkspaceMemberForWorkspaceMock,
  taskFindUniqueMock,
  taskEventFindUniqueMock,
  taskEventCreateMock,
  prismaTransactionMock,
  memberFindFirstMock,
  claimFindFirstMock,
  claimFindUniqueOrThrowMock,
  claimUpdateMock,
  claimUpdateManyMock,
  claimFindManyMock,
  createNotificationMock,
  refundMock,
  purchaseByIdentifierMock,
} = vi.hoisted(() => ({
  requestRefundMock: vi.fn(),
  pauseCoworkerGrantMock: vi.fn(),
  requireWorkspaceConsentAccessMock: vi.fn(),
  resolveBillingWorkspaceIdMock: vi.fn(),
  isWorkspaceAdminForWorkspaceMock: vi.fn(),
  isWorkspaceMemberForWorkspaceMock: vi.fn(),
  taskFindUniqueMock: vi.fn(),
  taskEventFindUniqueMock: vi.fn(),
  taskEventCreateMock: vi.fn().mockResolvedValue({ id: "evt_dispute" }),
  prismaTransactionMock: vi.fn(),
  memberFindFirstMock: vi.fn(),
  claimFindFirstMock: vi.fn(),
  claimFindUniqueOrThrowMock: vi.fn(),
  claimUpdateMock: vi.fn(),
  claimUpdateManyMock: vi.fn(),
  claimFindManyMock: vi.fn(),
  createNotificationMock: vi.fn().mockResolvedValue({ created: true }),
  refundMock: vi.fn(),
  purchaseByIdentifierMock: vi.fn(),
}));

vi.mock("@/clients/masumi", () => ({
  masumiClients: () => ({
    payment: {
      requestRefund: requestRefundMock,
      getPurchaseByBlockchainIdentifier: purchaseByIdentifierMock,
    },
  }),
}));

vi.mock("@/helpers/coworker-grants", () => ({
  pauseCoworkerGrant: pauseCoworkerGrantMock,
  resolveBillingWorkspaceId: resolveBillingWorkspaceIdMock,
  isWorkspaceAdminForWorkspace: isWorkspaceAdminForWorkspaceMock,
  isWorkspaceMemberForWorkspace: isWorkspaceMemberForWorkspaceMock,
}));

vi.mock("@/routes/v1/workspaces/[id]/ad-data-consent/access", () => ({
  requireWorkspaceConsentAccess: requireWorkspaceConsentAccessMock,
}));

vi.mock("@/helpers/notifications", () => ({
  createNotification: createNotificationMock,
}));

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});

vi.mock("@/lib/credits/refund", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/credits/refund")>();
  return {
    ...actual,
    refund: refundMock,
  };
});

vi.mock("@/lib/db/prisma", () => ({
  default: {
    $transaction: prismaTransactionMock,
    user: { findUnique: vi.fn().mockResolvedValue(null) },
    task: { findFirst: taskFindUniqueMock, findUnique: taskFindUniqueMock },
    taskEvent: {
      findUnique: taskEventFindUniqueMock,
      create: taskEventCreateMock,
    },
    taskPaymentClaim: {
      update: claimUpdateMock,
      updateMany: claimUpdateManyMock,
    },
    member: { findUnique: memberFindFirstMock, findFirst: memberFindFirstMock },
  },
  networkPrisma: () => ({
    // Split layout runs the sweep and the dispute mark (which locks its
    // requester) on the Network client.
    $transaction: (run: (tx: object) => unknown) =>
      prismaTransactionMock((tx: object) =>
        run({ ...tx, $queryRaw: async () => [{ id: "user_owner" }] }),
      ),
    taskPaymentClaim: {
      findUnique: claimFindFirstMock,
      findUniqueOrThrow: claimFindUniqueOrThrowMock,
      findFirst: claimFindFirstMock,
      update: claimUpdateMock,
      updateMany: claimUpdateManyMock,
      findMany: claimFindManyMock,
    },
  }),
}));

import { sweepMasumiDisputesAndReminders } from "@/helpers/coworker-spend-notices";
import mountTaskPaymentDisputeRoutes, {
  deriveTaskPaymentClaimDisputeInfo,
} from "./dispute-routes";

const WORKSPACE_ID = "22222222-2222-4222-8222-222222222222";
const CENTS = 10_000_000_000n;

function createApp(authContext: AuthenticationContext) {
  const scope = testNetworkScope();
  const app = new OpenAPIHonoWithAuth();
  app.onError(errorHandler);
  app.use("*", async (c, next) => {
    c.set("requestId", "req_dispute_test");
    c.set("isAuthenticated", true);
    c.set("authContext", authContext);
    c.set("networkScope", scope);
    return await next();
  });
  mountTaskPaymentDisputeRoutes(app);
  return { app, scope };
}

const ownerAuth: AuthenticationContext = {
  actor: "user",
  authenticationMethod: "session",
  userId: "user_owner",
  organizationId: null,
  role: "user",
};

describe("Masumi TaskPaymentClaim dispute routes & 24h unviewed reminder", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requestRefundMock.mockResolvedValue({
      isErr: () => false,
      isOk: () => true,
    });
    pauseCoworkerGrantMock.mockResolvedValue({});
    requireWorkspaceConsentAccessMock.mockResolvedValue(undefined);
    resolveBillingWorkspaceIdMock.mockImplementation(
      async ({ fallbackWorkspaceId }: { fallbackWorkspaceId: string }) =>
        fallbackWorkspaceId,
    );
    isWorkspaceAdminForWorkspaceMock.mockResolvedValue(true);
    isWorkspaceMemberForWorkspaceMock.mockResolvedValue(true);
    claimUpdateManyMock.mockResolvedValue({ count: 1 });
    refundMock.mockResolvedValue("tx_refund_1");
    createNotificationMock.mockResolvedValue({ created: true });
    taskEventFindUniqueMock.mockResolvedValue({ taskId: "tsk_1" });
    prismaTransactionMock.mockImplementation(
      async (cb: (tx: unknown) => unknown) =>
        cb({
          taskEvent: { create: taskEventCreateMock },
          taskPaymentClaim: {
            update: claimUpdateMock,
            updateMany: claimUpdateManyMock,
          },
        }),
    );
  });

  it("submits Masumi dispute within open 7-day window and optionally pauses the Coworker", async () => {
    const unlockFutureSec = Math.floor((Date.now() + 3 * 86_400_000) / 1000);
    taskFindUniqueMock.mockResolvedValue({
      id: "tsk_1",
      ownerId: "user_owner",
      workspaceId: WORKSPACE_ID,
      assigneeId: "cow_tp",
      workspace: { organizationId: null },
    });
    claimFindFirstMock.mockResolvedValue({
      id: "claim_1",
      taskEventId: "evt_1",
      agentId: "agent_1",
      blockchainIdentifier: "bc_123",
      status: TaskPaymentClaimStatus.PURCHASED,
      createdAt: new Date("2026-12-07T00:00:00Z"),
      purchasePayload: { unlockTime: unlockFutureSec },
      transaction: { amount: -35_000_000_000n },
      agent: { name: "Audit Agent" },
    });
    claimFindUniqueOrThrowMock.mockResolvedValue({
      id: "claim_1",
      taskEventId: "evt_1",
      agentId: "agent_1",
      status: TaskPaymentClaimStatus.DISPUTE_REQUESTED,
      createdAt: new Date("2026-12-07T00:00:00Z"),
      disputeRequestedAt: new Date(),
      disputeReason: "Wrong output",
      purchasePayload: { unlockTime: unlockFutureSec },
      transaction: { amount: -35_000_000_000n },
      agent: { name: "Audit Agent" },
    });

    const { app } = createApp(ownerAuth);
    const res = await app.request(
      "http://localhost/tsk_1/payments/claim_1/dispute",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          reason: "Wrong output",
          pauseCoworker: true,
        }),
      },
    );

    expect(res.status).toBe(200);
    expect(requestRefundMock).toHaveBeenCalledWith("bc_123");
    expect(pauseCoworkerGrantMock).toHaveBeenCalledWith(
      {
        coworkerId: "cow_tp",
        workspaceId: WORKSPACE_ID,
        actorUserId: "user_owner",
      },
      expect.any(Object),
    );
  });

  it("rejects dispute with 422 dispute_window_closed after unlockTime", async () => {
    const unlockPastSec = Math.floor((Date.now() - 60_000) / 1000);
    taskFindUniqueMock.mockResolvedValue({
      id: "tsk_1",
      ownerId: "user_owner",
      workspaceId: WORKSPACE_ID,
      assigneeId: "cow_tp",
      workspace: { organizationId: null },
    });
    claimFindFirstMock.mockResolvedValue({
      id: "claim_1",
      taskEventId: "evt_1",
      agentId: "agent_1",
      blockchainIdentifier: "bc_123",
      status: TaskPaymentClaimStatus.PURCHASED,
      createdAt: new Date("2026-11-01T00:00:00Z"),
      purchasePayload: { unlockTime: unlockPastSec },
      transaction: { amount: -35_000_000_000n },
      agent: { name: "Audit Agent" },
    });

    const { app } = createApp(ownerAuth);
    const res = await app.request(
      "http://localhost/tsk_1/payments/claim_1/dispute",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "Too late" }),
      },
    );

    expect(res.status).toBe(422);
    const body = (await res.json()) as {
      error?: { kind?: string };
      kind?: string;
    };
    expect(body.kind ?? body.error?.kind).toBe(
      CORE_API_ERROR_KINDS.DISPUTE_WINDOW_CLOSED,
    );
    expect(requestRefundMock).not.toHaveBeenCalled();
  });

  it("sends 24h pre-expiry reminder ONLY when the Task Owner has NOT viewed the Task since payment", async () => {
    const now = new Date("2026-12-07T12:00:00Z");
    const paidAt = new Date("2026-12-01T12:00:00Z");
    const unlockSoonSec = Math.floor(
      (now.getTime() + 12 * 60 * 60 * 1000) / 1000,
    );

    claimFindManyMock
      // 1st call: disputedClaims (none)
      .mockResolvedValueOnce([])
      // 2nd call: openClaims (2 claims: one unviewed, one already viewed)
      .mockResolvedValueOnce([
        {
          id: "claim_unviewed",
          taskEventId: "evt_unviewed",
          createdAt: paidAt,
          purchasePayload: { unlockTime: unlockSoonSec },
          agent: { name: "Audit Agent" },
          transaction: {
            amount: -5n * CENTS,
            taskId: "tsk_unviewed",
            coworkerId: "cow_tp",
          },
        },
        {
          id: "claim_viewed",
          taskEventId: "evt_viewed",
          createdAt: paidAt,
          purchasePayload: { unlockTime: unlockSoonSec },
          agent: { name: "Audit Agent" },
          transaction: {
            amount: -5n * CENTS,
            taskId: "tsk_viewed",
            coworkerId: "cow_tp",
          },
        },
      ]);
    claimUpdateMock.mockResolvedValue({});
    const scope = testNetworkScope();
    taskEventFindUniqueMock
      .mockResolvedValueOnce({
        task: {
          id: "tsk_unviewed",
          name: "Unviewed Task",
          ownerId: "user_owner",
          workspaceId: WORKSPACE_ID,
          ownerLastViewedAt: null,
          assignee: { name: "External Bot" },
        },
      })
      .mockResolvedValueOnce({
        task: {
          id: "tsk_viewed",
          name: "Viewed Task",
          ownerId: "user_owner",
          workspaceId: WORKSPACE_ID,
          ownerLastViewedAt: new Date("2026-12-02T09:00:00Z"),
          assignee: { name: "External Bot" },
        },
      });

    const summary = await sweepMasumiDisputesAndReminders(scope, now);

    expect(summary.remindersSent).toBe(1);
    expect(createNotificationMock).toHaveBeenCalledTimes(1);
    expect(createNotificationMock).toHaveBeenCalledWith(
      expect.objectContaining({
        referenceId: "tsk_unviewed",
        messageKey: "Notifications.Billing.masumiDisputeWindowExpiring",
      }),
    );
    expect(claimUpdateMock).toHaveBeenCalledWith({
      where: { id: "claim_unviewed" },
      data: { disputeReminderSentAt: now },
    });
  });

  it("does NOT refund credits when DisputedWithdrawn settled to the seller, and refunds atomically when settled to buyer", async () => {
    const now = new Date("2026-12-07T12:00:00Z");
    const scope = testNetworkScope();

    claimFindManyMock
      .mockResolvedValueOnce([
        {
          id: "claim_seller_won",
          blockchainIdentifier: "bc_seller",
          transaction: {
            userId: "user_1",
            organizationId: null,
            amount: -10n * CENTS,
          },
        },
        {
          id: "claim_buyer_won",
          blockchainIdentifier: "bc_buyer",
          transaction: {
            userId: "user_1",
            organizationId: null,
            amount: -10n * CENTS,
          },
        },
      ])
      .mockResolvedValueOnce([]);

    purchaseByIdentifierMock
      .mockResolvedValueOnce({
        isErr: () => false,
        isOk: () => true,
        value: {
          onChainState: "DisputedWithdrawn",
          WithdrawnForSeller: [{ amount: "1000000" }],
          WithdrawnForBuyer: [],
        },
      })
      .mockResolvedValueOnce({
        isErr: () => false,
        isOk: () => true,
        value: {
          onChainState: "DisputedWithdrawn",
          WithdrawnForSeller: [],
          WithdrawnForBuyer: [{ amount: "1000000" }],
        },
      });

    const summary = await sweepMasumiDisputesAndReminders(scope, now);

    expect(summary.settledRefunds).toBe(1);
    expect(refundMock).toHaveBeenCalledTimes(1);
    expect(claimUpdateManyMock).toHaveBeenCalledWith({
      where: {
        id: "claim_buyer_won",
        status: TaskPaymentClaimStatus.DISPUTE_REQUESTED,
        refundTransactionId: null,
      },
      data: { status: TaskPaymentClaimStatus.REFUNDED },
    });
    expect(claimUpdateMock).toHaveBeenCalledWith({
      where: { id: "claim_buyer_won" },
      data: { refundTransactionId: "tx_refund_1" },
    });
  });

  it("reverts pre-call CAS back to PURCHASED when requestRefund fails and node confirms FundsLocked", async () => {
    const unlockFutureSec = Math.floor((Date.now() + 3 * 86_400_000) / 1000);
    taskFindUniqueMock.mockResolvedValue({
      id: "tsk_1",
      ownerId: "user_owner",
      organizationId: null,
      workspaceId: WORKSPACE_ID,
      assigneeId: "cow_tp",
    });
    claimFindFirstMock.mockResolvedValue({
      id: "claim_1",
      taskEventId: "evt_1",
      agentId: "agent_1",
      blockchainIdentifier: "bc_fail",
      status: TaskPaymentClaimStatus.PURCHASED,
      disputeRequestedAt: null,
      createdAt: new Date("2026-12-07T00:00:00Z"),
      purchasePayload: { unlockTime: unlockFutureSec },
      transaction: { amount: -35_000_000_000n },
      agent: { name: "Audit Agent" },
    });
    requestRefundMock.mockResolvedValueOnce({
      isErr: () => true,
      isOk: () => false,
      error: "rejected",
    });
    purchaseByIdentifierMock.mockResolvedValueOnce({
      isErr: () => false,
      isOk: () => true,
      value: { onChainState: "FundsLocked" },
    });

    const { app } = createApp(ownerAuth);
    const res = await app.request(
      "http://localhost/tsk_1/payments/claim_1/dispute",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "Wrong output" }),
      },
    );

    expect(res.status).toBe(422);
    expect(claimUpdateManyMock).toHaveBeenCalledTimes(2);
    expect(claimUpdateManyMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: TaskPaymentClaimStatus.PURCHASED,
        }),
      }),
    );
  });

  it("treats already-disputed node state as recoverable success without reverting DISPUTE_REQUESTED", async () => {
    const unlockFutureSec = Math.floor((Date.now() + 3 * 86_400_000) / 1000);
    taskFindUniqueMock.mockResolvedValue({
      id: "tsk_1",
      ownerId: "user_owner",
      organizationId: null,
      workspaceId: WORKSPACE_ID,
      assigneeId: "cow_tp",
    });
    claimFindFirstMock.mockResolvedValue({
      id: "claim_1",
      taskEventId: "evt_1",
      agentId: "agent_1",
      blockchainIdentifier: "bc_already",
      status: TaskPaymentClaimStatus.PURCHASED,
      disputeRequestedAt: null,
      createdAt: new Date("2026-12-07T00:00:00Z"),
      purchasePayload: { unlockTime: unlockFutureSec },
      transaction: { amount: -35_000_000_000n },
      agent: { name: "Audit Agent" },
    });
    claimFindUniqueOrThrowMock.mockResolvedValue({
      id: "claim_1",
      taskEventId: "evt_1",
      agentId: "agent_1",
      status: TaskPaymentClaimStatus.DISPUTE_REQUESTED,
      createdAt: new Date("2026-12-07T00:00:00Z"),
      disputeRequestedAt: new Date(),
      disputeReason: "Retry",
      purchasePayload: { unlockTime: unlockFutureSec },
      transaction: { amount: -35_000_000_000n },
      agent: { name: "Audit Agent" },
    });
    requestRefundMock.mockResolvedValueOnce({
      isErr: () => true,
      isOk: () => false,
      error: "409 already requested",
    });
    purchaseByIdentifierMock.mockResolvedValueOnce({
      isErr: () => false,
      isOk: () => true,
      value: {
        onChainState: "FundsLocked",
        NextAction: { requestedAction: "SetRefundRequestedRequested" },
      },
    });

    const { app } = createApp(ownerAuth);
    const res = await app.request(
      "http://localhost/tsk_1/payments/claim_1/dispute",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "Retry" }),
      },
    );

    expect(res.status).toBe(200);
    expect(claimUpdateManyMock).toHaveBeenCalledTimes(1);
  });

  it("forbids a removed org member (former task.ownerId) from filing a dispute", async () => {
    taskFindUniqueMock.mockResolvedValue({
      id: "tsk_1",
      ownerId: "user_owner",
      organizationId: "org_1",
      workspaceId: WORKSPACE_ID,
      assigneeId: "cow_tp",
    });
    isWorkspaceAdminForWorkspaceMock.mockResolvedValueOnce(false);
    isWorkspaceMemberForWorkspaceMock.mockResolvedValueOnce(false);

    const { app } = createApp({ ...ownerAuth, organizationId: "org_1" });
    const res = await app.request(
      "http://localhost/tsk_1/payments/claim_1/dispute",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "Unauthorized" }),
      },
    );

    expect(res.status).toBe(403);
    expect(requestRefundMock).not.toHaveBeenCalled();
  });

  it("reverts CAS when requestRefund fails on ResultSubmitted without queued refund action", async () => {
    const unlockFutureSec = Math.floor((Date.now() + 3 * 86_400_000) / 1000);
    taskFindUniqueMock.mockResolvedValue({
      id: "tsk_1",
      ownerId: "user_owner",
      organizationId: null,
      workspaceId: WORKSPACE_ID,
      assigneeId: "cow_tp",
    });
    claimFindFirstMock.mockResolvedValue({
      id: "claim_1",
      taskEventId: "evt_1",
      agentId: "agent_1",
      blockchainIdentifier: "bc_result_sub",
      status: TaskPaymentClaimStatus.PURCHASED,
      disputeRequestedAt: null,
      createdAt: new Date("2026-12-07T00:00:00Z"),
      purchasePayload: { unlockTime: unlockFutureSec },
      transaction: { amount: -35_000_000_000n },
      agent: { name: "Audit Agent" },
    });
    requestRefundMock.mockResolvedValueOnce({
      isErr: () => true,
      isOk: () => false,
      error: "transient",
    });
    purchaseByIdentifierMock.mockResolvedValueOnce({
      isErr: () => false,
      isOk: () => true,
      value: {
        onChainState: "ResultSubmitted",
        NextAction: { requestedAction: "None" },
      },
    });

    const { app } = createApp(ownerAuth);
    const res = await app.request(
      "http://localhost/tsk_1/payments/claim_1/dispute",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "Bad result" }),
      },
    );

    expect(res.status).toBe(422);
    expect(claimUpdateManyMock).toHaveBeenCalledTimes(2);
  });

  it("marks retired seller-won claims (PURCHASED + disputeRequestedAt) as CLOSED and reverts CAS on Withdrawn", async () => {
    const unlockFutureSec = Math.floor((Date.now() + 3 * 86_400_000) / 1000);
    const info = deriveTaskPaymentClaimDisputeInfo(
      {
        status: TaskPaymentClaimStatus.PURCHASED,
        purchasePayload: { unlockTime: unlockFutureSec },
        disputeRequestedAt: new Date("2026-12-06T00:00:00Z"),
      },
      new Date(),
    );
    expect(info.disputeStatus).toBe("CLOSED");
    expect(info.canRequestDispute).toBe(false);

    taskFindUniqueMock.mockResolvedValue({
      id: "tsk_1",
      ownerId: "user_owner",
      organizationId: null,
      workspaceId: WORKSPACE_ID,
      assigneeId: "cow_tp",
    });
    claimFindFirstMock.mockResolvedValue({
      id: "claim_1",
      taskEventId: "evt_1",
      agentId: "agent_1",
      blockchainIdentifier: "bc_withdrawn",
      status: TaskPaymentClaimStatus.PURCHASED,
      disputeRequestedAt: null,
      createdAt: new Date("2026-12-07T00:00:00Z"),
      purchasePayload: { unlockTime: unlockFutureSec },
      transaction: { amount: -35_000_000_000n },
      agent: { name: "Audit Agent" },
    });
    requestRefundMock.mockResolvedValueOnce({
      isErr: () => true,
      isOk: () => false,
      error: "already_withdrawn",
    });
    purchaseByIdentifierMock.mockResolvedValueOnce({
      isErr: () => false,
      isOk: () => true,
      value: {
        onChainState: "Withdrawn",
        NextAction: { requestedAction: "None" },
      },
    });

    const { app } = createApp(ownerAuth);
    const res = await app.request(
      "http://localhost/tsk_1/payments/claim_1/dispute",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "Too late" }),
      },
    );

    expect(res.status).toBe(422);
    expect(claimUpdateManyMock).toHaveBeenCalledTimes(2);
  });

  it("defers outbox requestRefund self-heal within the 60s HTTP grace window", async () => {
    const now = new Date("2026-12-07T12:00:30Z");
    const scope = testNetworkScope();

    claimFindManyMock
      .mockResolvedValueOnce([
        {
          id: "claim_fresh",
          blockchainIdentifier: "bc_fresh",
          createdAt: new Date("2026-12-07T12:00:00Z"),
          disputeRequestedAt: new Date("2026-12-07T12:00:10Z"),
          purchasePayload: {
            unlockTime: Math.floor((now.getTime() + 86_400_000) / 1000),
          },
          transaction: {
            userId: "user_1",
            organizationId: null,
            amount: -10n * CENTS,
          },
        },
      ])
      .mockResolvedValueOnce([]);

    purchaseByIdentifierMock.mockResolvedValueOnce({
      isErr: () => false,
      isOk: () => true,
      value: {
        onChainState: "FundsLocked",
        NextAction: { requestedAction: "None" },
      },
    });

    await sweepMasumiDisputesAndReminders(scope, now);
    expect(requestRefundMock).not.toHaveBeenCalled();
  });

  it.each(
    agentCredentials({
      actor: "user",
      authenticationMethod: "session",
      userId: "user_owner",
      organizationId: null,
      role: "user",
    } satisfies UserAuthenticationContext),
  )(
    "rejects Masumi dispute for %s with person_approval_required (ADR 0077)",
    async (_label, auth) => {
      const { app } = createApp(auth);
      const res = await app.request(
        "http://localhost/tsk_1/payments/claim_1/dispute",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ reason: "Wrong output" }),
        },
      );

      await expectPersonApprovalRequired(
        res,
        new URL("/tasks/tsk_1", getWebAppBaseUrl()).toString(),
      );
      expect(requestRefundMock).not.toHaveBeenCalled();
    },
  );
});
