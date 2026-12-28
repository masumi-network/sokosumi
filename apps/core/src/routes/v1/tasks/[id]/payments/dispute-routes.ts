import { createRoute, z } from "@hono/zod-openapi";
import {
  Channel,
  MemberRole,
  TaskPaymentClaimStatus,
} from "@sokosumi/database";
import { CORE_API_ERROR_KINDS, convertCentsToCredits } from "@sokosumi/utils";

import { masumiClients } from "@/clients/masumi";
import { normalizeMasumiTimestampToMs } from "@/helpers/coworker-credit-safety";
import {
  isWorkspaceAdminForWorkspace,
  isWorkspaceMemberForWorkspace,
  pauseCoworkerGrant,
  resolveBillingWorkspaceId,
} from "@/helpers/coworker-grants";
import {
  conflict,
  forbidden,
  notFound,
  unprocessableEntity,
} from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { NetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requirePersonApproval } from "@/middleware/auth";
import { requireWorkspaceConsentAccess } from "@/routes/v1/workspaces/[id]/ad-data-consent/access";
import {
  requestTaskPaymentDisputeSchema,
  taskPaymentClaimSummarySchema,
} from "@/schemas/coworker-grant.schema";

const disputeParamsSchema = z.object({
  id: z
    .string()
    .min(1)
    .openapi({ param: { name: "id", in: "path" } }),
  claimId: z
    .string()
    .min(1)
    .openapi({
      param: { name: "claimId", in: "path" },
    }),
});

export type TaskPaymentClaimDisputeStatus =
  | "OPEN_WINDOW"
  | "DISPUTE_REQUESTED"
  | "DISPUTED_REFUNDED"
  | "SETTLED"
  | "CLOSED";

function extractMasumiPayloadTimestamp(
  purchasePayload: unknown,
  field: "unlockTime" | "externalDisputeUnlockTime",
): Date | null {
  if (!purchasePayload || typeof purchasePayload !== "object") return null;
  const raw = (purchasePayload as Record<string, unknown>)[field];
  if (
    typeof raw !== "string" &&
    typeof raw !== "number" &&
    typeof raw !== "bigint"
  ) {
    return null;
  }
  try {
    const ms = normalizeMasumiTimestampToMs(raw);
    const date = new Date(Number(ms));
    return Number.isNaN(date.getTime()) ? null : date;
  } catch {
    return null;
  }
}

export function extractMasumiUnlockTime(purchasePayload: unknown): Date | null {
  return extractMasumiPayloadTimestamp(purchasePayload, "unlockTime");
}

export function extractMasumiExternalDisputeUnlockTime(
  purchasePayload: unknown,
): Date | null {
  return extractMasumiPayloadTimestamp(
    purchasePayload,
    "externalDisputeUnlockTime",
  );
}

export function deriveTaskPaymentClaimDisputeInfo(
  claim: {
    status: TaskPaymentClaimStatus;
    purchasePayload: unknown;
    disputeRequestedAt: Date | null;
  },
  now: Date = new Date(),
): {
  unlockTime: Date | null;
  disputeStatus: TaskPaymentClaimDisputeStatus;
  canRequestDispute: boolean;
} {
  const unlockTime = extractMasumiUnlockTime(claim.purchasePayload);
  if (claim.status === TaskPaymentClaimStatus.REFUNDED) {
    return {
      unlockTime,
      disputeStatus: claim.disputeRequestedAt ? "DISPUTED_REFUNDED" : "CLOSED",
      canRequestDispute: false,
    };
  }
  if (claim.status === TaskPaymentClaimStatus.DISPUTE_REQUESTED) {
    return {
      unlockTime,
      disputeStatus: "DISPUTE_REQUESTED",
      canRequestDispute: false,
    };
  }
  if (claim.status === TaskPaymentClaimStatus.PURCHASED) {
    if (claim.disputeRequestedAt != null) {
      return {
        unlockTime,
        disputeStatus: "CLOSED",
        canRequestDispute: false,
      };
    }
    if (unlockTime && now < unlockTime) {
      return {
        unlockTime,
        disputeStatus: "OPEN_WINDOW",
        canRequestDispute: true,
      };
    }
    return {
      unlockTime,
      disputeStatus: "SETTLED",
      canRequestDispute: false,
    };
  }
  return {
    unlockTime,
    disputeStatus: "CLOSED",
    canRequestDispute: false,
  };
}

export async function loadTaskPaymentClaimSummaries(
  taskId: string,
  networkScope: NetworkScope,
): Promise<Array<z.infer<typeof taskPaymentClaimSummarySchema>>> {
  const db = networkScope.networkDb;
  if (!("taskPaymentClaim" in db) || !db.taskPaymentClaim) {
    return [];
  }
  const eventIds = await prisma.taskEvent.findMany({
    where: { taskId },
    select: { id: true },
  });
  if (eventIds.length === 0) return [];

  const claims = await db.taskPaymentClaim.findMany({
    where: {
      taskEventId: { in: eventIds.map((e) => e.id) },
    },
    include: {
      agent: { select: { name: true } },
      transaction: { select: { amount: true } },
    },
    orderBy: [{ createdAt: "desc" }],
  });

  const now = new Date();
  return claims.map((claim) => {
    const info = deriveTaskPaymentClaimDisputeInfo(claim, now);
    const absAmount =
      claim.transaction.amount < 0n
        ? -claim.transaction.amount
        : claim.transaction.amount;
    return {
      claimId: claim.id,
      taskEventId: claim.taskEventId,
      agentId: claim.agentId,
      agentName: claim.agent?.name ?? null,
      credits: convertCentsToCredits(absAmount),
      unlockTime: info.unlockTime ? info.unlockTime.toISOString() : null,
      disputeStatus: info.disputeStatus,
      canRequestDispute: info.canRequestDispute,
      disputeRequestedAt: claim.disputeRequestedAt
        ? claim.disputeRequestedAt.toISOString()
        : null,
      disputeReason: claim.disputeReason,
      createdAt: claim.createdAt.toISOString(),
    };
  });
}

const disputeRoute = createRoute({
  method: "post",
  path: "/{id}/payments/{claimId}/dispute",
  operationId: "requestTaskPaymentClaimDispute",
  description:
    "Request an on-chain Masumi escrow dispute/refund for a TaskPaymentClaim within its 7-day unlock window. Optionally pauses the assigned Coworker in the workspace.",
  tags: ["Tasks"],
  request: {
    params: disputeParamsSchema,
    body: {
      content: {
        "application/json": { schema: requestTaskPaymentDisputeSchema },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(
      taskPaymentClaimSummarySchema,
      "Masumi dispute requested",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
    409: jsonErrorResponse("Conflict"),
    422: jsonErrorResponse("Unprocessable Entity"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(disputeRoute, async (c) => {
    const { id: taskId, claimId } = c.req.valid("param");
    // A person initiates an on-chain Masumi dispute in Sokosumi (ADR 0077).
    const userContext = requirePersonApproval(
      c.var.authContext,
      `/tasks/${encodeURIComponent(taskId)}`,
    );
    const body = c.req.valid("json");
    const { networkScope } = c.var;

    const task = await prisma.task.findFirst({
      where: { id: taskId, archivedAt: null },
      select: {
        id: true,
        ownerId: true,
        organizationId: true,
        workspaceId: true,
        assigneeId: true,
      },
    });
    if (!task) {
      throw notFound("Task not found");
    }

    const billingWorkspaceId = await resolveBillingWorkspaceId({
      ownerId: task.ownerId,
      organizationId: task.organizationId,
      fallbackWorkspaceId: task.workspaceId,
    });
    const isBillingWorkspaceAdmin = await isWorkspaceAdminForWorkspace({
      workspaceId: billingWorkspaceId,
      userId: userContext.userId,
    });
    const isPlacementWorkspaceAdmin =
      task.workspaceId === billingWorkspaceId
        ? isBillingWorkspaceAdmin
        : await isWorkspaceAdminForWorkspace({
            workspaceId: task.workspaceId,
            userId: userContext.userId,
          });

    const isActiveOwner =
      task.ownerId === userContext.userId &&
      (isBillingWorkspaceAdmin ||
        (await isWorkspaceMemberForWorkspace({
          workspaceId: billingWorkspaceId,
          userId: userContext.userId,
        })));

    if (!isActiveOwner && !isBillingWorkspaceAdmin) {
      throw forbidden(
        "Only an active Task owner or a workspace owner/admin may request a Masumi payment dispute",
      );
    }

    if (body.pauseCoworker && task.assigneeId) {
      const pauseAdminWorkspaces = [
        ...(isPlacementWorkspaceAdmin ? [task.workspaceId] : []),
        ...(isBillingWorkspaceAdmin && billingWorkspaceId !== task.workspaceId
          ? [billingWorkspaceId]
          : []),
      ];
      if (pauseAdminWorkspaces.length === 0) {
        await requireWorkspaceConsentAccess({
          workspaceId: billingWorkspaceId,
          userId: userContext.userId,
          allowedRoles: [MemberRole.OWNER, MemberRole.ADMIN],
        });
      } else {
        for (const wsId of pauseAdminWorkspaces) {
          await requireWorkspaceConsentAccess({
            workspaceId: wsId,
            userId: userContext.userId,
            allowedRoles: [MemberRole.OWNER, MemberRole.ADMIN],
          });
        }
      }
    }

    const db = networkScope.networkDb;
    const claim = await db.taskPaymentClaim.findUnique({
      where: { id: claimId },
      include: {
        agent: { select: { name: true } },
        transaction: { select: { amount: true } },
      },
    });
    if (!claim || !claim.taskEventId) {
      throw notFound("Task payment claim not found");
    }

    const event = await prisma.taskEvent.findUnique({
      where: { id: claim.taskEventId },
      select: { taskId: true },
    });
    if (!event || event.taskId !== taskId) {
      throw notFound("Task payment claim not found");
    }

    if (
      claim.status !== TaskPaymentClaimStatus.PURCHASED ||
      claim.disputeRequestedAt != null
    ) {
      throw conflict(
        claim.disputeRequestedAt != null
          ? "A dispute has already been requested for this payment claim"
          : `Cannot dispute a payment claim in status ${claim.status}`,
      );
    }

    const now = new Date();
    const unlockTime = extractMasumiUnlockTime(claim.purchasePayload);
    if (!unlockTime || now >= unlockTime) {
      throw unprocessableEntity("The Masumi dispute window has closed", {
        kind: CORE_API_ERROR_KINDS.DISPUTE_WINDOW_CLOSED,
      });
    }

    // Durable pre-call CAS: mark DISPUTE_REQUESTED BEFORE calling the external
    // Masumi payment service so a process crash or DB outage after external
    // submission never strands the claim in PURCHASED (sweepMasumiDisputesAndReminders
    // reconciles every DISPUTE_REQUESTED claim against on-chain state).
    const casClaim = await db.taskPaymentClaim.updateMany({
      where: {
        id: claim.id,
        status: TaskPaymentClaimStatus.PURCHASED,
        disputeRequestedAt: null,
      },
      data: {
        status: TaskPaymentClaimStatus.DISPUTE_REQUESTED,
        disputeRequestedAt: now,
        disputeRequestedById: userContext.userId,
        disputeReason: body.reason ?? null,
      },
    });
    if (casClaim.count !== 1) {
      throw conflict(
        "This payment claim is already disputed or no longer eligible",
      );
    }

    const paymentClient = masumiClients(networkScope.network).payment;
    const refundResult = await paymentClient.requestRefund(
      claim.blockchainIdentifier,
    );
    if (refundResult.isErr()) {
      const lookup = await paymentClient.getPurchaseByBlockchainIdentifier(
        claim.blockchainIdentifier,
      );
      const onChain =
        lookup.isOk() && lookup.value
          ? String(lookup.value.onChainState ?? "")
          : null;
      const requestedAction =
        lookup.isOk() && lookup.value
          ? String(lookup.value.NextAction?.requestedAction ?? "")
          : null;
      const isRefundRequestQueued =
        requestedAction === "SetRefundRequestedRequested" ||
        requestedAction === "SetRefundRequestedInitiated";
      const alreadyDisputedOnNode =
        onChain === "Disputed" ||
        onChain === "RefundRequested" ||
        onChain === "RefundWithdrawn" ||
        onChain === "DisputedWithdrawn" ||
        isRefundRequestQueued;

      if (alreadyDisputedOnNode) {
        // Recoverable success: the dispute is already recorded on the node;
        // keep DISPUTE_REQUESTED so the sweep reconciles the refund.
      } else if (onChain === "Withdrawn" || onChain === "FundsOrDatumInvalid") {
        // Seller already withdrew or escrow datum is invalid: retire out of
        // DISPUTE_REQUESTED while keeping disputeRequestedAt set so the summary
        // stays CLOSED (canRequestDispute: false) instead of reopening OPEN_WINDOW.
        await db.taskPaymentClaim.updateMany({
          where: {
            id: claim.id,
            status: TaskPaymentClaimStatus.DISPUTE_REQUESTED,
            disputeRequestedAt: now,
            refundTransactionId: null,
          },
          data: {
            status: TaskPaymentClaimStatus.PURCHASED,
            disputeReminderSentAt: now,
          },
        });
        throw unprocessableEntity("The Masumi dispute window has closed", {
          kind: CORE_API_ERROR_KINDS.DISPUTE_WINDOW_CLOSED,
        });
      } else if (onChain === "FundsLocked" || onChain === "ResultSubmitted") {
        // Deterministic pre-dispute failure confirmed by node: safely revert CAS.
        await db.taskPaymentClaim.updateMany({
          where: {
            id: claim.id,
            status: TaskPaymentClaimStatus.DISPUTE_REQUESTED,
            disputeRequestedAt: now,
            refundTransactionId: null,
          },
          data: {
            status: TaskPaymentClaimStatus.PURCHASED,
            disputeRequestedAt: null,
            disputeRequestedById: null,
            disputeReason: null,
          },
        });
        throw unprocessableEntity(
          "Failed to submit Masumi refund dispute to payment service",
        );
      }
      // Ambiguous lookup error: keep DISPUTE_REQUESTED so the reconciler sweep
      // either submits or settles the refund without stranding buyer credits.
    }

    const updatedClaim = await db.taskPaymentClaim.findUniqueOrThrow({
      where: { id: claim.id },
      include: {
        agent: { select: { name: true } },
        transaction: { select: { amount: true } },
      },
    });

    await prisma.$transaction(async (tx) => {
      if (body.pauseCoworker && task.assigneeId) {
        const workspacesToPause = [
          ...(isPlacementWorkspaceAdmin ? [task.workspaceId] : []),
          ...(isBillingWorkspaceAdmin && billingWorkspaceId !== task.workspaceId
            ? [billingWorkspaceId]
            : []),
        ].sort();
        for (const wsId of workspacesToPause) {
          await pauseCoworkerGrant(
            {
              coworkerId: task.assigneeId,
              workspaceId: wsId,
              actorUserId: userContext.userId,
            },
            tx,
          );
        }
      }

      const reasonSuffix = body.reason ? `: ${body.reason}` : "";
      await tx.taskEvent.create({
        data: {
          taskId: task.id,
          userId: userContext.userId,
          comment: `Requested Masumi escrow dispute${reasonSuffix}`,
          channel: Channel.SOKOSUMI,
        },
      });
    });

    const info = deriveTaskPaymentClaimDisputeInfo(updatedClaim, now);
    const absAmount =
      updatedClaim.transaction.amount < 0n
        ? -updatedClaim.transaction.amount
        : updatedClaim.transaction.amount;

    return ok(
      c,
      taskPaymentClaimSummarySchema.parse({
        claimId: updatedClaim.id,
        taskEventId: updatedClaim.taskEventId,
        agentId: updatedClaim.agentId,
        agentName: updatedClaim.agent?.name ?? null,
        credits: convertCentsToCredits(absAmount),
        unlockTime: info.unlockTime,
        disputeStatus: info.disputeStatus,
        canRequestDispute: info.canRequestDispute,
        disputeRequestedAt: updatedClaim.disputeRequestedAt,
        disputeReason: updatedClaim.disputeReason,
        createdAt: updatedClaim.createdAt,
      }),
    );
  });
}
