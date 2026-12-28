import { createRoute, z } from "@hono/zod-openapi";
import { TaskSpendApprovalStatus, TaskStatus } from "@sokosumi/database";
import { convertCentsToCredits } from "@sokosumi/utils";
import { requireTaskReadForRouteVars } from "@/helpers/access-control";
import {
  computeSuggestedTaskCapCents,
  getCoworkerGrant,
  getCoworkerRollingSpendCents,
} from "@/helpers/coworker-grants";
import { badRequest, notFound } from "@/helpers/error";
import { requestJobScope } from "@/helpers/job-projection";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import { mapTask } from "@/helpers/task";
import {
  taskJobProjectionInclude,
  withTaskResponseJobs,
} from "@/helpers/task-job-projection";
import { resolveTaskRefToId } from "@/helpers/task-ref";
import { loadTaskAncestors } from "@/helpers/task-subtasks";
import { buildHumanTaskVisibilityWhere } from "@/helpers/task-visibility";
import prisma from "@/lib/db/prisma";
import { recordCoreError } from "@/lib/evlog";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  isCoworkerAuthContext,
  isUserAuthContext,
  requireUserContext,
} from "@/middleware/auth";
import { requireWorkspaceContext } from "@/middleware/workspace";
import { taskSchema } from "@/schemas/task.schema";
import { loadTaskSeoAuditLink } from "@/services/seo-task-audit-link";
import { buildTaskIncludeForViewer } from "@/types/task";
import { loadTaskPaymentClaimSummaries } from "./payments/dispute-routes";
import { mapTaskSpendApprovalToSummary } from "./spend-approvals/routes";

const paramsSchema = z.object({
  id: z.string().openapi({
    param: { name: "id", in: "path" },
    description:
      "Task id, or a project identifier such as SOK-123 (case-insensitive, resolved in the active workspace, including a prefix the project has since changed; a trailing slug like SOK-123-fix-login is ignored).",
    example: "SOK-123",
  }),
});

const querySchema = z.object({
  archived: z
    .enum(["true", "false"])
    .optional()
    .openapi({
      param: { name: "archived", in: "query" },
      description:
        "true reads an archived Task instead, read-only, with the same access as the archived list. People only; coworkers and Soko Bots get 400.",
      example: "true",
    }),
});

const route = createRoute({
  method: "get",
  path: "/{id}",
  description:
    "Retrieve task details by task id or by project identifier such as SOK-123. A former identifier still resolves after the task moves projects or the project prefix changes.",
  tags: ["Tasks"],
  request: {
    params: paramsSchema,
    query: querySchema,
  },
  responses: {
    200: jsonSuccessResponse(taskSchema, "Retrieve task"),
    400: jsonErrorResponse("Bad Request"),
    401: jsonErrorResponse("Unauthorized"),
    404: jsonErrorResponse("Not Found"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { id } = c.req.valid("param");
    const { archived } = c.req.valid("query");
    const { authContext, workspaceContext } = c.var;

    if (archived === "true") {
      if (!isUserAuthContext(authContext)) {
        throw badRequest("Only people can read archived Tasks.");
      }
      const { userId } = requireUserContext(authContext);
      const { workspaceId: archivedWorkspaceId } =
        requireWorkspaceContext(workspaceContext);
      const jobScope = requestJobScope(c.var.networkScope);
      // Same rows as GET /tasks?archived=true lists.
      const archivedTask = await prisma.task.findFirst({
        where: {
          id: await resolveTaskRefToId(id, archivedWorkspaceId, prisma),
          archivedAt: { not: null },
          workspaceId: archivedWorkspaceId,
          ...buildHumanTaskVisibilityWhere(userId),
        },
        include: taskJobProjectionInclude(
          buildTaskIncludeForViewer(
            authContext,
            archivedWorkspaceId,
            c.var.workspaceContext?.workspaceId,
          ),
          jobScope,
        ),
      });
      if (!archivedTask) {
        throw notFound("Task not found");
      }
      return ok(
        c,
        taskSchema.parse({
          ...mapTask(
            await withTaskResponseJobs(archivedTask, jobScope),
            authContext,
          ),
          ancestors: await loadTaskAncestors(archivedTask.parentTaskId, prisma),
        }),
      );
    }

    const workspaceId =
      isUserAuthContext(authContext) ||
      (isCoworkerAuthContext(authContext) && authContext.context)
        ? requireWorkspaceContext(workspaceContext).workspaceId
        : null;

    const jobScope = requestJobScope(c.var.networkScope);
    const include = taskJobProjectionInclude(
      buildTaskIncludeForViewer(
        authContext,
        workspaceId,
        c.var.workspaceContext?.workspaceId,
      ),
      jobScope,
    );
    const taskId = workspaceId
      ? await resolveTaskRefToId(id, workspaceId, prisma)
      : id;
    const task = await requireTaskReadForRouteVars(
      c.var,
      taskId,
      prisma,
      include,
    );

    // A coworker reads only what it is assigned; parent names would leak.
    const [ancestors, seoAudit, pendingApproval, paymentClaims] =
      await Promise.all([
        isCoworkerAuthContext(authContext)
          ? []
          : loadTaskAncestors(task.parentTaskId, prisma),
        loadTaskSeoAuditLink(c.var, task.id),
        "taskSpendApproval" in prisma && prisma.taskSpendApproval
          ? prisma.taskSpendApproval.findFirst({
              where: {
                taskId: task.id,
                status: TaskSpendApprovalStatus.PENDING,
                expiresAt: { gt: new Date() },
              },
              include: { coworker: { select: { name: true } } },
            })
          : Promise.resolve(null),
        isCoworkerAuthContext(authContext)
          ? []
          : loadTaskPaymentClaimSummaries(task.id, c.var.networkScope).catch(
              () => [],
            ),
      ]);
    let pendingSpendApproval = null;
    if (
      task.status === TaskStatus.APPROVAL_REQUIRED &&
      !pendingApproval &&
      "taskSpendApproval" in prisma &&
      prisma.taskSpendApproval
    ) {
      const now = new Date();
      const reportReleaseFailure = (cause: unknown) => {
        recordCoreError(
          { operation: "task_spend_approval_expiry", taskId: task.id },
          {
            message: "An expired spend request was not released on read",
            why: "Expiring the request or returning its Task to Ready failed",
            fix: "Check whether the Task waits for approval without an open spend request.",
            cause,
          },
        );
        return { count: 0 };
      };
      const expired = await prisma.taskSpendApproval
        .updateMany({
          where: {
            taskId: task.id,
            status: TaskSpendApprovalStatus.PENDING,
            expiresAt: { lte: now },
          },
          data: { status: TaskSpendApprovalStatus.EXPIRED },
        })
        .catch(reportReleaseFailure);
      // Only release tasks whose spend approval just expired here; never clear
      // normal non-spend APPROVAL_REQUIRED gates that have no spend approval.
      if (expired.count > 0) {
        const released = await prisma.task
          .updateMany({
            where: {
              id: task.id,
              status: TaskStatus.APPROVAL_REQUIRED,
              spendApprovals: {
                none: {
                  status: TaskSpendApprovalStatus.PENDING,
                  expiresAt: { gt: now },
                },
              },
            },
            data: { status: TaskStatus.READY },
          })
          .catch(reportReleaseFailure);
        if (released.count > 0) {
          task.status = TaskStatus.READY;
        }
      }
    }
    if (pendingApproval) {
      const [suggestedCents, rolling, activeGrant] = await Promise.all([
        computeSuggestedTaskCapCents({
          coworkerId: pendingApproval.coworkerId,
          workspaceId: pendingApproval.workspaceId,
          networkScope: c.var.networkScope,
        }).catch(() => null),
        getCoworkerRollingSpendCents({
          coworkerId: pendingApproval.coworkerId,
          workspaceId: pendingApproval.workspaceId,
          taskId: task.id,
          networkScope: c.var.networkScope,
        }).catch(() => null),
        getCoworkerGrant({
          coworkerId: pendingApproval.coworkerId,
          workspaceId: pendingApproval.workspaceId,
        }).catch(() => null),
      ]);
      const requiredTaskCapCents =
        (rolling?.taskSpentCents ?? 0n) + pendingApproval.quotedCents;
      const effectiveSuggestedCents =
        suggestedCents !== null && suggestedCents >= requiredTaskCapCents
          ? suggestedCents
          : requiredTaskCapCents;
      const currentDailyMaxCredits =
        activeGrant?.maxDailyCents !== null &&
        activeGrant?.maxDailyCents !== undefined
          ? convertCentsToCredits(activeGrant.maxDailyCents)
          : null;
      pendingSpendApproval = {
        ...mapTaskSpendApprovalToSummary(pendingApproval),
        suggestedTaskMaxCredits: convertCentsToCredits(effectiveSuggestedCents),
        currentDailyMaxCredits,
      };
    }
    return ok(
      c,
      taskSchema.parse({
        ...mapTask(await withTaskResponseJobs(task, jobScope), authContext),
        ancestors,
        seoAudit,
        pendingSpendApproval,
        paymentClaims,
      }),
    );
  });
}
