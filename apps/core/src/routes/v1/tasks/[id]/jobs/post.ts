import { createRoute } from "@hono/zod-openapi";
import { type Prisma, TaskSpendApprovalRail } from "@sokosumi/database";
import { waitUntil } from "@vercel/functions";
import { requireTaskCollaboration } from "@/helpers/access-control";
import {
  isRestrictedThirdPartyCoworker,
  requireTaskStatusChargeable,
} from "@/helpers/coworker-credit-safety";
import { resolveBillingWorkspaceId } from "@/helpers/coworker-grants";
import { assertCoworkerGrantActiveForSpend } from "@/helpers/coworker-spend-guard";
import { emitThirdPartySpendNotice } from "@/helpers/coworker-spend-notices";
import { forbidden } from "@/helpers/error";
import { createAgentJobForUser } from "@/helpers/job";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { created } from "@/helpers/response";
import prisma from "@/lib/db/prisma";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  requireDailyCredits,
  requireTaskDailyCredits,
} from "@/lib/soko-bot/daily-credit-cap";
import { isCoworkerAuthContext, isSokoBotAuthContext } from "@/middleware/auth";
import { jobSummarySchema } from "@/schemas/job.schema";
import { createTaskJobRequestSchema } from "@/schemas/task.schema";
import { flattenJob } from "@/types/job";
import { taskParamsSchema } from "../../params";

const route = createRoute({
  method: "post",
  path: "/{id}/jobs",
  description: "Add a job to a task",
  tags: ["Tasks"],
  request: {
    params: taskParamsSchema,
    body: {
      content: {
        "application/json": {
          schema: createTaskJobRequestSchema,
        },
      },
    },
  },
  responses: {
    201: jsonSuccessResponse(jobSummarySchema, "Job added to task"),
    400: jsonErrorResponse("Bad Request"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
    409: jsonErrorResponse("Conflict"),
    422: jsonErrorResponse("Unprocessable Entity"),
    500: jsonErrorResponse("Internal Server Error"),
    503: jsonErrorResponse(
      "Service Unavailable - Preprod is paused or its state could not be read",
    ),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const authContext = c.var.authContext;
    if (
      !isCoworkerAuthContext(authContext) &&
      !isSokoBotAuthContext(authContext)
    ) {
      throw forbidden("Agent authentication required");
    }

    const { id: taskId } = c.req.valid("param");
    // Assigned-agent-only collaboration: this endpoint is agent-scoped and
    // intentionally does NOT honor X-Context-* delegation. Standalone user job
    // creation uses POST /agents/{id}/jobs.
    // See SOK-554: per-coworker delegation authz before broadening this.
    const task = await requireTaskCollaboration(authContext, taskId);
    requireTaskStatusChargeable(task.status);

    if (
      isCoworkerAuthContext(authContext) &&
      isRestrictedThirdPartyCoworker(authContext, c.var.networkScope.network)
    ) {
      const billingWorkspaceId = await resolveBillingWorkspaceId({
        ownerId: task.ownerId,
        organizationId: task.organizationId,
        fallbackWorkspaceId: task.workspaceId,
      });
      await assertCoworkerGrantActiveForSpend({
        authContext,
        workspaceId: task.workspaceId,
        billingWorkspaceId,
        network: c.var.networkScope.network,
      });
    }

    const { agentId, inputData, inputSchema, maxCredits, name, approvalId } =
      c.req.valid("json");

    // A Soko Bot's daily limit, before the seller starts and again with the
    // debit: a Coworker's hire counts for the bot that gave it the Task.
    // Preprod hires charge no credits.
    const requireWithinLimit = async (
      tx: Pick<Prisma.TransactionClient, "$queryRaw">,
      cents: bigint,
    ) => {
      if (c.var.networkScope.network !== "mainnet") return;
      if (isSokoBotAuthContext(authContext))
        await requireDailyCredits(tx, authContext.sokoBotId, cents);
      else await requireTaskDailyCredits(tx, taskId, cents);
    };

    const job = await createAgentJobForUser({
      scope: c.var.networkScope,
      owner: {
        ownerId: task.ownerId,
        organizationId: task.organizationId,
        workspaceId: task.workspaceId,
      },
      creator: isSokoBotAuthContext(authContext)
        ? { kind: "soko_bot", sokoBotId: authContext.sokoBotId }
        : { kind: "coworker", coworkerId: authContext.coworkerId },
      agentInput: {
        agentId,
        inputData,
        inputSchema,
        maxCredits,
        name,
      },
      taskContext: {
        taskId,
      },
      beforeSellerStart: (cents) => requireWithinLimit(prisma, cents),
      authorize: async (tx, cents) => {
        const currentTask = await requireTaskCollaboration(
          authContext,
          taskId,
          tx,
        );
        requireTaskStatusChargeable(currentTask.status);
        await requireWithinLimit(tx, cents);
      },
      masumiDisputeWindowAuthContext: authContext,
      ...(isCoworkerAuthContext(authContext)
        ? {
            coworkerSpendGuard: {
              authContext,
              workspaceId: task.workspaceId,
              taskId,
              rail: TaskSpendApprovalRail.JOB,
              agentId,
              approvalId: approvalId ?? null,
            },
          }
        : {}),
    });

    const flattened = flattenJob({
      ...job,
      network: c.var.networkScope.network,
    });
    if (
      isRestrictedThirdPartyCoworker(authContext, c.var.networkScope.network) &&
      job.transactionId &&
      flattened.credits > 0
    ) {
      waitUntil(
        emitThirdPartySpendNotice({
          recipientUserId: task.ownerId,
          workspaceId: task.workspaceId,
          taskId,
          taskName: task.name,
          coworkerName: "Coworker",
          agentName: job.name ?? null,
          credits: flattened.credits,
          remainingBudgetCredits: null,
          unlockTime: job.unlockTime ?? null,
          rail: "masumi",
          transactionId: job.transactionId,
        }),
      );
    }

    return created(c, jobSummarySchema.parse(flattened));
  });
}
