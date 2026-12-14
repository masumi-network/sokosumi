import { createRoute, z } from "@hono/zod-openapi";
import {
  Channel,
  CoworkerGrantStatus,
  CoworkerSpendPolicy,
  MemberRole,
  TaskSpendApprovalReason,
  TaskSpendApprovalStatus,
  TaskStatus,
} from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { CORE_API_ERROR_KINDS, convertCentsToCredits } from "@sokosumi/utils";

import {
  boundTaskCapForActor,
  getCoworkerGrant,
  isWorkspaceAdminForWorkspace,
  lockCoworkerGrantPolicy,
  lockTaskSpendPolicy,
  optionalCreditsToCents,
  resolveBillingWorkspaceId,
} from "@/helpers/coworker-grants";
import { SPEND_APPROVAL_APPROVED_TTL_MS } from "@/helpers/coworker-spend-guard";
import { conflict, forbidden, notFound } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import { dispatchTaskNotification } from "@/helpers/task-notifications";
import prisma from "@/lib/db/prisma";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireInteractiveUserAuthContext } from "@/middleware/auth";
import { requireWorkspaceConsentAccess } from "@/routes/v1/workspaces/[id]/ad-data-consent/access";
import {
  approveTaskSpendRequestSchema,
  denyTaskSpendRequestSchema,
  taskSpendApprovalSummarySchema,
} from "@/schemas/coworker-grant.schema";

const approvalParamsSchema = z.object({
  id: z
    .string()
    .min(1)
    .openapi({ param: { name: "id", in: "path" } }),
  approvalId: z.uuid().openapi({ param: { name: "approvalId", in: "path" } }),
});

const taskViewParamsSchema = z.object({
  id: z
    .string()
    .min(1)
    .openapi({ param: { name: "id", in: "path" } }),
});

const approveRoute = createRoute({
  method: "post",
  path: "/{id}/spend-approvals/{approvalId}/approve",
  operationId: "approveTaskSpendApproval",
  description:
    "Approve a pending third-party Coworker spend request on a Task, issuing a single-use 24h voucher and returning the Task to READY",
  tags: ["Tasks"],
  request: {
    params: approvalParamsSchema,
    body: {
      content: {
        "application/json": { schema: approveTaskSpendRequestSchema },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(
      taskSpendApprovalSummarySchema,
      "Approved spend voucher",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
    409: jsonErrorResponse("Conflict"),
  },
});

const denyRoute = createRoute({
  method: "post",
  path: "/{id}/spend-approvals/{approvalId}/deny",
  operationId: "denyTaskSpendApproval",
  description:
    "Deny a pending third-party Coworker spend request on a Task, emitting a denial event and returning the Task to READY",
  tags: ["Tasks"],
  request: {
    params: approvalParamsSchema,
    body: {
      content: {
        "application/json": { schema: denyTaskSpendRequestSchema },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(
      taskSpendApprovalSummarySchema,
      "Denied spend request",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
    409: jsonErrorResponse("Conflict"),
  },
});

const viewedRoute = createRoute({
  method: "post",
  path: "/{id}/viewed",
  operationId: "markTaskViewed",
  description:
    "Record that the Task Owner viewed this Task (suppresses redundant 24h pre-expiry Masumi dispute reminders)",
  tags: ["Tasks"],
  request: {
    params: taskViewParamsSchema,
  },
  responses: {
    200: jsonSuccessResponse(
      z.object({ recorded: z.boolean() }),
      "Task view recorded",
    ),
    401: jsonErrorResponse("Unauthorized"),
    404: jsonErrorResponse("Not Found"),
  },
});

async function resolveApprovalAuthority(params: {
  taskId: string;
  userId: string;
}): Promise<{
  task: {
    id: string;
    ownerId: string | null;
    assigneeUserId: string | null;
    organizationId: string | null;
    workspaceId: string;
    status: TaskStatus;
    name: string;
    projectId: string | null;
    project: { name: string } | null;
    assignee: { name: string } | null;
    assigneeSokoBot: { name: string | null } | null;
  };
  isWorkspaceAdmin: boolean;
  billingWorkspaceId: string;
}> {
  const task = await prisma.task.findFirst({
    where: { id: params.taskId, archivedAt: null },
    select: {
      id: true,
      ownerId: true,
      assigneeUserId: true,
      organizationId: true,
      workspaceId: true,
      status: true,
      name: true,
      projectId: true,
      project: { select: { name: true } },
      assignee: { select: { name: true } },
      assigneeSokoBot: { select: { name: true } },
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

  const isWorkspaceAdmin = await isWorkspaceAdminForWorkspace({
    workspaceId: billingWorkspaceId,
    userId: params.userId,
  });

  const isOwner = task.ownerId === params.userId;
  if (!isOwner && !isWorkspaceAdmin) {
    throw forbidden(
      "Only the Task owner or a workspace owner/admin may decide spend approvals",
    );
  }

  return { task, isWorkspaceAdmin, billingWorkspaceId };
}

export function mapTaskSpendApprovalToSummary(approval: {
  id: string;
  createdAt: Date;
  taskId: string;
  coworkerId: string;
  workspaceId: string;
  network: string;
  rail: "JOB" | "X402_JOB" | "X402_PAYMENT" | "MASUMI_PAYMENT";
  agentId: string | null;
  agentName: string | null;
  quotedCents: bigint;
  reason: TaskSpendApprovalReason;
  overageCents: bigint | null;
  status: TaskSpendApprovalStatus;
  expiresAt: Date;
  approvedAt: Date | null;
  consumedAt: Date | null;
  coworker?: { name: string } | null;
}) {
  return {
    id: approval.id,
    createdAt: approval.createdAt,
    taskId: approval.taskId,
    coworkerId: approval.coworkerId,
    coworkerName: approval.coworker?.name ?? null,
    workspaceId: approval.workspaceId,
    network: approval.network,
    rail: approval.rail,
    agentId: approval.agentId,
    agentName: approval.agentName,
    quotedCredits: convertCentsToCredits(approval.quotedCents),
    reason: approval.reason,
    overageCredits:
      approval.overageCents !== null
        ? convertCentsToCredits(approval.overageCents)
        : null,
    status: approval.status,
    expiresAt: approval.expiresAt,
    approvedAt: approval.approvedAt,
    consumedAt: approval.consumedAt,
  };
}

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(approveRoute, async (c) => {
    const userContext = requireInteractiveUserAuthContext(c.var.authContext);
    const { id: taskId, approvalId } = c.req.valid("param");
    const body = c.req.valid("json");

    const { task, isWorkspaceAdmin, billingWorkspaceId } =
      await resolveApprovalAuthority({
        taskId,
        userId: userContext.userId,
      });

    const now = new Date();
    const { updated, eventId, freshTask } = await prisma.$transaction(
      async (tx) => {
        const currentTask = await tx.task.findFirst({
          where: { id: taskId, archivedAt: null },
          select: {
            id: true,
            ownerId: true,
            assigneeUserId: true,
            organizationId: true,
            workspaceId: true,
            status: true,
            maxCents: true,
            name: true,
            projectId: true,
            project: { select: { name: true } },
            assignee: { select: { name: true } },
            assigneeSokoBot: { select: { name: true } },
          },
        });
        if (!currentTask) {
          throw notFound("Task not found");
        }
        const currentBillingWorkspaceId = await resolveBillingWorkspaceId(
          {
            ownerId: currentTask.ownerId,
            organizationId: currentTask.organizationId,
            fallbackWorkspaceId: currentTask.workspaceId,
          },
          tx,
        );
        if (currentBillingWorkspaceId !== billingWorkspaceId) {
          throw conflict("Task workspace changed; reload and retry");
        }

        const [locked] = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id"
          FROM ${sharedTable("task_spend_approval")}
          WHERE "id" = ${approvalId}::uuid AND "taskId" = ${taskId}
          FOR UPDATE
        `;
        if (!locked) {
          throw notFound("Spend approval not found");
        }

        const approval = await tx.taskSpendApproval.findFirst({
          where: { id: approvalId, taskId },
          include: { coworker: { select: { name: true } } },
        });
        if (!approval) {
          throw notFound("Spend approval not found");
        }
        if (approval.workspaceId !== currentBillingWorkspaceId) {
          throw conflict(
            "Spend approval no longer matches this Task's billing workspace",
          );
        }
        if (approval.status !== TaskSpendApprovalStatus.PENDING) {
          throw conflict(
            `Spend approval is already ${approval.status.toLowerCase()}`,
          );
        }
        if (approval.expiresAt <= now) {
          await tx.taskSpendApproval.updateMany({
            where: {
              id: approval.id,
              status: TaskSpendApprovalStatus.PENDING,
            },
            data: { status: TaskSpendApprovalStatus.EXPIRED },
          });
          throw forbidden("Spend approval has expired", {
            kind: CORE_API_ERROR_KINDS.SPEND_APPROVAL_INVALID,
          });
        }

        const grant = await getCoworkerGrant(
          {
            coworkerId: approval.coworkerId,
            workspaceId: approval.workspaceId,
          },
          tx,
        );
        if (grant?.pausedAt) {
          throw forbidden("This Coworker is paused in this workspace", {
            kind: CORE_API_ERROR_KINDS.COWORKER_GRANT_PAUSED,
          });
        }
        if (
          grant &&
          (grant.status === CoworkerGrantStatus.REVOKED ||
            grant.status === CoworkerGrantStatus.DENIED)
        ) {
          throw forbidden("This Coworker grant was revoked or denied", {
            kind: CORE_API_ERROR_KINDS.COWORKER_GRANT_REVOKED,
          });
        }

        const isApprovalWorkspaceAdmin =
          approval.workspaceId === currentBillingWorkspaceId
            ? isWorkspaceAdmin
            : await isWorkspaceAdminForWorkspace(
                {
                  workspaceId: approval.workspaceId,
                  userId: userContext.userId,
                },
                tx,
              );

        if (
          (approval.reason === TaskSpendApprovalReason.CAP_EXCEEDED ||
            body.mode === "raise_grant_cap") &&
          !isApprovalWorkspaceAdmin
        ) {
          throw forbidden(
            "Only a workspace owner or admin may override or raise Coworker grant caps",
          );
        }
        if (body.mode === "raise_grant_cap") {
          await requireWorkspaceConsentAccess({
            workspaceId: approval.workspaceId,
            userId: userContext.userId,
            allowedRoles: [MemberRole.OWNER, MemberRole.ADMIN],
          });
        }

        const voucherExpiresAt = new Date(
          now.getTime() + SPEND_APPROVAL_APPROVED_TTL_MS,
        );
        const transitioned = await tx.taskSpendApproval.updateMany({
          where: {
            id: approval.id,
            taskId,
            status: TaskSpendApprovalStatus.PENDING,
            expiresAt: { gt: now },
          },
          data: {
            status: TaskSpendApprovalStatus.APPROVED,
            approvedAt: now,
            approvedById: userContext.userId,
            expiresAt: voucherExpiresAt,
          },
        });
        if (transitioned.count !== 1) {
          throw conflict("Spend approval was already decided");
        }
        const updatedApproval = await tx.taskSpendApproval.findUniqueOrThrow({
          where: { id: approval.id },
          include: { coworker: { select: { name: true } } },
        });

        if (body.mode === "auto_approve_task") {
          await lockTaskSpendPolicy(taskId, tx);
          const requestedCap = optionalCreditsToCents(body.newTaskMaxCredits);
          const effectiveCap =
            requestedCap !== undefined ? requestedCap : currentTask.maxCents;
          const boundedCap = await boundTaskCapForActor(
            {
              coworkerId: approval.coworkerId,
              billingWorkspaceId: approval.workspaceId,
              isWorkspaceAdmin: isApprovalWorkspaceAdmin,
              maxCents: effectiveCap,
              autoApproveSpendWithinCap: true,
            },
            tx,
          );
          await tx.task.update({
            where: { id: taskId },
            data: {
              autoApproveSpendWithinCap: true,
              maxCents: boundedCap,
              ...(currentTask.status === TaskStatus.APPROVAL_REQUIRED
                ? { status: TaskStatus.READY }
                : {}),
            },
          });
        } else if (body.mode === "raise_grant_cap") {
          await lockCoworkerGrantPolicy(
            {
              coworkerId: approval.coworkerId,
              workspaceId: approval.workspaceId,
            },
            tx,
          );
          await lockTaskSpendPolicy(taskId, tx);
          const nextDailyCents = optionalCreditsToCents(
            body.newDailyMaxCredits,
          );
          const nextTaskMaxCents = optionalCreditsToCents(
            body.newTaskMaxCredits,
          );
          if (nextDailyCents !== undefined) {
            await tx.coworkerGrant.upsert({
              where: {
                coworkerId_workspaceId: {
                  coworkerId: approval.coworkerId,
                  workspaceId: approval.workspaceId,
                },
              },
              create: {
                coworkerId: approval.coworkerId,
                workspaceId: approval.workspaceId,
                status: CoworkerGrantStatus.GRANTED,
                scopes: ["tasks.collaborate", "credits.spend_agents"],
                spendPolicy: CoworkerSpendPolicy.CAPPED,
                maxDailyCents: nextDailyCents,
                resolvedAt: now,
                resolvedById: userContext.userId,
              },
              update: {
                maxDailyCents: nextDailyCents,
                ...(grant?.spendPolicy === CoworkerSpendPolicy.NONE
                  ? { spendPolicy: CoworkerSpendPolicy.CAPPED }
                  : {}),
                resolvedAt: now,
                resolvedById: userContext.userId,
              },
            });
          }
          await tx.task.update({
            where: { id: taskId },
            data: {
              ...(nextTaskMaxCents !== undefined
                ? { maxCents: nextTaskMaxCents }
                : {}),
              ...(currentTask.status === TaskStatus.APPROVAL_REQUIRED
                ? { status: TaskStatus.READY }
                : {}),
            },
          });
        } else if (currentTask.status === TaskStatus.APPROVAL_REQUIRED) {
          await tx.task.update({
            where: { id: taskId },
            data: { status: TaskStatus.READY },
          });
        }

        const credits = convertCentsToCredits(approval.quotedCents);
        const event = await tx.taskEvent.create({
          data: {
            taskId,
            status:
              currentTask.status === TaskStatus.APPROVAL_REQUIRED
                ? TaskStatus.READY
                : null,
            userId: userContext.userId,
            comment: `Approved spend of ${credits} credits`,
            channel: Channel.SOKOSUMI,
          },
          select: { id: true },
        });

        return {
          updated: updatedApproval,
          eventId: event.id,
          freshTask: currentTask,
        };
      },
    );

    await dispatchTaskNotification(
      freshTask ?? task,
      eventId,
      TaskStatus.READY,
      userContext.userId,
    );

    return ok(
      c,
      taskSpendApprovalSummarySchema.parse(
        mapTaskSpendApprovalToSummary(updated),
      ),
    );
  });

  app.openapi(denyRoute, async (c) => {
    const userContext = requireInteractiveUserAuthContext(c.var.authContext);
    const { id: taskId, approvalId } = c.req.valid("param");
    const body = c.req.valid("json");

    const { task } = await resolveApprovalAuthority({
      taskId,
      userId: userContext.userId,
    });

    const { updated, eventId } = await prisma.$transaction(async (tx) => {
      const [locked] = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id"
        FROM ${sharedTable("task_spend_approval")}
        WHERE "id" = ${approvalId}::uuid AND "taskId" = ${taskId}
        FOR UPDATE
      `;
      if (!locked) {
        throw notFound("Spend approval not found");
      }

      const approval = await tx.taskSpendApproval.findFirst({
        where: { id: approvalId, taskId },
        include: { coworker: { select: { name: true } } },
      });
      if (!approval) {
        throw notFound("Spend approval not found");
      }
      if (approval.status !== TaskSpendApprovalStatus.PENDING) {
        throw conflict(
          `Spend approval is already ${approval.status.toLowerCase()}`,
        );
      }

      const transitioned = await tx.taskSpendApproval.updateMany({
        where: {
          id: approval.id,
          taskId,
          status: TaskSpendApprovalStatus.PENDING,
        },
        data: {
          status: TaskSpendApprovalStatus.DENIED,
          approvedById: userContext.userId,
        },
      });
      if (transitioned.count !== 1) {
        throw conflict("Spend approval was already decided");
      }
      const denied = await tx.taskSpendApproval.findUniqueOrThrow({
        where: { id: approval.id },
        include: { coworker: { select: { name: true } } },
      });

      if (task.status === TaskStatus.APPROVAL_REQUIRED) {
        await tx.task.update({
          where: { id: taskId },
          data: { status: TaskStatus.READY },
        });
      }

      const credits = convertCentsToCredits(approval.quotedCents);
      const comment = body.reason
        ? `Denied spend request of ${credits} credits: ${body.reason}`
        : `Denied spend request of ${credits} credits`;
      const event = await tx.taskEvent.create({
        data: {
          taskId,
          status:
            task.status === TaskStatus.APPROVAL_REQUIRED
              ? TaskStatus.READY
              : null,
          userId: userContext.userId,
          comment,
          channel: Channel.SOKOSUMI,
        },
        select: { id: true },
      });

      return { updated: denied, eventId: event.id };
    });

    await dispatchTaskNotification(
      task,
      eventId,
      TaskStatus.READY,
      userContext.userId,
    );

    return ok(
      c,
      taskSpendApprovalSummarySchema.parse(
        mapTaskSpendApprovalToSummary(updated),
      ),
    );
  });

  app.openapi(viewedRoute, async (c) => {
    const userContext = requireInteractiveUserAuthContext(c.var.authContext);
    const { id: taskId } = c.req.valid("param");

    const task = await prisma.task.findFirst({
      where: { id: taskId, archivedAt: null },
      select: { id: true, ownerId: true },
    });
    if (!task) {
      throw notFound("Task not found");
    }

    if (task.ownerId === userContext.userId) {
      await prisma.task.update({
        where: { id: task.id },
        data: { ownerLastViewedAt: new Date() },
      });
      return ok(c, { recorded: true });
    }

    return ok(c, { recorded: false });
  });
}
