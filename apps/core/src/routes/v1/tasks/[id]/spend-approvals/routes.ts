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
import { CORE_API_ERROR_KINDS, convertCentsToCredits } from "@sokosumi/utils";

import {
  getCoworkerGrant,
  optionalCreditsToCents,
} from "@/helpers/coworker-grants";
import { SPEND_APPROVAL_APPROVED_TTL_MS } from "@/helpers/coworker-spend-guard";
import { conflict, forbidden, notFound } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import { dispatchTaskNotification } from "@/helpers/task-notifications";
import prisma from "@/lib/db/prisma";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireInteractiveUserAuthContext } from "@/middleware/auth";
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

  let isWorkspaceAdmin = false;
  if (task.organizationId) {
    const member = await prisma.member.findUnique({
      where: {
        userId_organizationId: {
          userId: params.userId,
          organizationId: task.organizationId,
        },
      },
      select: { role: true },
    });
    isWorkspaceAdmin =
      member?.role === MemberRole.OWNER || member?.role === MemberRole.ADMIN;
  } else {
    isWorkspaceAdmin = task.ownerId === params.userId;
  }

  const isOwner = task.ownerId === params.userId;
  if (!isOwner && !isWorkspaceAdmin) {
    throw forbidden(
      "Only the Task owner or a workspace owner/admin may decide spend approvals",
    );
  }

  return { task, isWorkspaceAdmin };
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

    const { task, isWorkspaceAdmin } = await resolveApprovalAuthority({
      taskId,
      userId: userContext.userId,
    });

    const now = new Date();
    const { updated, eventId } = await prisma.$transaction(async (tx) => {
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
      if (approval.expiresAt <= now) {
        await tx.taskSpendApproval.update({
          where: { id: approval.id },
          data: { status: TaskSpendApprovalStatus.EXPIRED },
        });
        throw forbidden("Spend approval has expired", {
          kind: CORE_API_ERROR_KINDS.SPEND_APPROVAL_INVALID,
        });
      }

      const grant = await getCoworkerGrant(
        { coworkerId: approval.coworkerId, workspaceId: approval.workspaceId },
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

      if (
        (approval.reason === TaskSpendApprovalReason.CAP_EXCEEDED ||
          body.mode === "raise_grant_cap") &&
        !isWorkspaceAdmin
      ) {
        throw forbidden(
          "Only a workspace owner or admin may override or raise Coworker grant caps",
        );
      }

      const voucherExpiresAt = new Date(
        now.getTime() + SPEND_APPROVAL_APPROVED_TTL_MS,
      );
      const updatedApproval = await tx.taskSpendApproval.update({
        where: { id: approval.id },
        data: {
          status: TaskSpendApprovalStatus.APPROVED,
          approvedAt: now,
          approvedById: userContext.userId,
          expiresAt: voucherExpiresAt,
        },
        include: { coworker: { select: { name: true } } },
      });

      if (body.mode === "auto_approve_task") {
        let nextTaskMaxCents = optionalCreditsToCents(body.newTaskMaxCredits);
        // Bound non-admin task cap by org grant defaultTaskMaxCents or maxDailyCents if set.
        if (
          !isWorkspaceAdmin &&
          nextTaskMaxCents !== undefined &&
          nextTaskMaxCents !== null
        ) {
          const ceiling = grant?.defaultTaskMaxCents ?? grant?.maxDailyCents;
          if (
            ceiling !== null &&
            ceiling !== undefined &&
            nextTaskMaxCents > ceiling
          ) {
            nextTaskMaxCents = ceiling;
          }
        }
        await tx.task.update({
          where: { id: taskId },
          data: {
            autoApproveSpendWithinCap: true,
            ...(nextTaskMaxCents !== undefined
              ? { maxCents: nextTaskMaxCents }
              : {}),
            ...(task.status === TaskStatus.APPROVAL_REQUIRED
              ? { status: TaskStatus.READY }
              : {}),
          },
        });
      } else if (body.mode === "raise_grant_cap") {
        const nextDailyCents = optionalCreditsToCents(body.newDailyMaxCredits);
        const nextTaskMaxCents = optionalCreditsToCents(body.newTaskMaxCredits);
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
            ...(task.status === TaskStatus.APPROVAL_REQUIRED
              ? { status: TaskStatus.READY }
              : {}),
          },
        });
      } else if (task.status === TaskStatus.APPROVAL_REQUIRED) {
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
            task.status === TaskStatus.APPROVAL_REQUIRED
              ? TaskStatus.READY
              : null,
          userId: userContext.userId,
          comment: `Approved spend of ${credits} credits`,
          channel: Channel.SOKOSUMI,
        },
        select: { id: true },
      });

      return { updated: updatedApproval, eventId: event.id };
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

  app.openapi(denyRoute, async (c) => {
    const userContext = requireInteractiveUserAuthContext(c.var.authContext);
    const { id: taskId, approvalId } = c.req.valid("param");
    const body = c.req.valid("json");

    const { task } = await resolveApprovalAuthority({
      taskId,
      userId: userContext.userId,
    });

    const { updated, eventId } = await prisma.$transaction(async (tx) => {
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

      const denied = await tx.taskSpendApproval.update({
        where: { id: approval.id },
        data: {
          status: TaskSpendApprovalStatus.DENIED,
          approvedById: userContext.userId,
        },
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
