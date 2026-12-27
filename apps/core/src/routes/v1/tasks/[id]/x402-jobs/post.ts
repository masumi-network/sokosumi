import { createRoute } from "@hono/zod-openapi";
import { TaskSpendApprovalRail } from "@sokosumi/database";
import { waitUntil } from "@vercel/functions";

import { requireTaskCollaboration } from "@/helpers/access-control";
import {
  isRestrictedThirdPartyCoworker,
  requireTaskStatusChargeable,
} from "@/helpers/coworker-credit-safety";
import { emitThirdPartySpendNotice } from "@/helpers/coworker-spend-notices";
import { forbidden } from "@/helpers/error";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  requireDailyCredits,
  requireTaskDailyCredits,
} from "@/lib/soko-bot/daily-credit-cap";
import {
  isCoworkerAuthContext,
  isSharedSokoBotAuthContext,
  isSokoBotAuthContext,
} from "@/middleware/auth";
import { paymentScope } from "@/middleware/network-scope";
import {
  limitX402JobBody,
  x402JobParams,
  x402JobRequestBody,
  x402JobResponse,
  x402JobResponses,
} from "@/routes/v1/x402-job-route";
import { createTaskX402JobRequestSchema } from "@/schemas/x402-job.schema";
import { hireX402Job } from "@/services/x402-job.service";

const CONTEXT_HEADER_PREFIX = "x-context-";

const route = createRoute({
  method: "post",
  path: "/{id}/x402-jobs",
  description:
    "Hire a listed x402 agent as a Job on this Task. Requires a direct coworker API key or a personal Soko Bot that collaborates on the Task, without X-Context-* headers. Project and workspace Soko Bots are refused. Core calls the resource, verifies its 402 against the agent's registered x402 payment source, signs the payment, charges the Task owner or the Task organization, replays the call, and stores the answer on the Job. Nothing is charged when a step before the charge fails. After the charge, the charge stands: a failed paid call is a FAILED Job. Only when the seller never settles the payment is the charge refunded, after the payment authorization expires. Repeating the idempotencyKey on this Task returns the same Job.",
  tags: ["Tasks"],
  request: {
    params: x402JobParams,
    body: x402JobRequestBody(createTaskX402JobRequestSchema),
  },
  responses: x402JobResponses,
});

export default function mount(app: OpenAPIHonoWithAuth) {
  limitX402JobBody(app, "/:id/x402-jobs");

  app.openapi(route, async (c) => {
    const { authContext } = c.var;
    // The Task names the payer, so no actor may name another through a
    // context header, whatever the auth middleware did with it.
    if (
      Object.keys(c.req.header()).some((name) =>
        name.toLowerCase().startsWith(CONTEXT_HEADER_PREFIX),
      )
    ) {
      throw forbidden(
        "Remove the X-Context-* headers: this route acts only for the authenticated agent",
      );
    }
    if (
      !isCoworkerAuthContext(authContext) &&
      !isSokoBotAuthContext(authContext)
    ) {
      throw forbidden("Agent authentication required");
    }
    // A project or workspace bot has no Task collaboration rule yet.
    if (isSharedSokoBotAuthContext(authContext)) {
      throw forbidden(
        "Only a personal Soko Bot can hire on a Task; project and workspace Soko Bots cannot",
      );
    }
    const { id: taskId } = c.req.valid("param");
    const task = await requireTaskCollaboration(authContext, taskId);
    const { agentId, approvalId, ...request } = c.req.valid("json");

    const result = await hireX402Job({
      catalogScope: createNetworkScope("mainnet"),
      agentId,
      request,
      owner: {
        ownerId: task.ownerId,
        organizationId: task.organizationId,
        workspaceId: task.workspaceId,
      },
      creator: isSokoBotAuthContext(authContext)
        ? { kind: "soko_bot", sokoBotId: authContext.sokoBotId }
        : { kind: "coworker", coworkerId: authContext.coworkerId },
      taskId,
      keyScope: `task:${taskId}`,
      paymentScope: async (payloadNetwork, billed, db) =>
        await paymentScope(c, { payloadNetwork, billed, db }),
      preflightFreshHire: () => {
        requireTaskStatusChargeable(task.status);
      },
      ...(isCoworkerAuthContext(authContext)
        ? {
            coworkerSpendGuard: {
              authContext,
              workspaceId: task.workspaceId,
              taskId,
              rail: TaskSpendApprovalRail.X402_JOB,
              agentId,
              approvalId: approvalId ?? null,
              idempotencyKey: request.idempotencyKey,
            },
          }
        : {}),
      authorize: async (tx, cents) => {
        const now = await requireTaskCollaboration(authContext, taskId, tx);
        requireTaskStatusChargeable(now.status);
        if (isSokoBotAuthContext(authContext))
          await requireDailyCredits(tx, authContext.sokoBotId, cents);
        else await requireTaskDailyCredits(tx, taskId, cents);
        return {
          ownerId: now.ownerId,
          organizationId: now.organizationId,
          workspaceId: now.workspaceId,
        };
      },
    });
    if (
      result.created &&
      result.chargedCredits > 0 &&
      isRestrictedThirdPartyCoworker(authContext, result.network)
    ) {
      waitUntil(
        (async () => {
          const coworker = await prisma.coworker
            .findUnique({
              where: { id: authContext.coworkerId },
              select: { name: true },
            })
            .catch(() => null);
          await emitThirdPartySpendNotice({
            recipientUserId: task.ownerId,
            workspaceId: task.workspaceId,
            taskId,
            taskName: task.name,
            coworkerName: coworker?.name ?? "Coworker",
            agentName: result.job.name ?? null,
            credits: result.chargedCredits,
            remainingBudgetCredits: null,
            unlockTime: null,
            rail: "x402",
            transactionId: result.job.transaction?.id ?? result.job.id,
          });
        })(),
      );
    }
    return x402JobResponse(c, result);
  });
}
