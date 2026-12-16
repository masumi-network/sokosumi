import { createRoute, z } from "@hono/zod-openapi";
import { type SharedDb, TaskVisibility } from "@sokosumi/database";
import { netTable } from "@sokosumi/database/sql-tables";
import {
  requireOwnerForPersonalWorkspace,
  requireTaskAssignableCoworker,
  requireTaskMoveAccess,
} from "@/helpers/access-control";
import { deliverCalendarInvalidationsNow } from "@/helpers/calendar-invalidation";
import { lockCalendarScope, lockTaskRows } from "@/helpers/calendar-locks";
import {
  assertWorkspaceThirdPartyTaskAddAllowed,
  lockTaskSpendPolicy,
} from "@/helpers/coworker-grants";
import { badRequest, conflict } from "@/helpers/error";
import { requestJobScope } from "@/helpers/job-projection";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { resolveMemberOrganizationById } from "@/helpers/organization";
import { resolveWorkspaceForContextOrNotFound } from "@/helpers/personal-workspace-error";
import { ok } from "@/helpers/response";
import { requireSeoTaskExecutionUnchanged } from "@/helpers/seo-task-execution";
import { requireTaskAssignableSokoBot } from "@/helpers/soko-bot-task-assign";
import { mapTask } from "@/helpers/task";
import {
  readWorkspaceMoveTaskResponse,
  taskJobProjectionInclude,
} from "@/helpers/task-job-projection";
import { requireTaskNotParked } from "@/helpers/vendor-grants";
import {
  createNetworkScope,
  sharedTxAsNetworkDb,
} from "@/lib/db/network-scope";
import { serializableTransaction } from "@/lib/db/transaction";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { networksThatAreOn } from "@/lib/network";
import { requireOwnerUserContext } from "@/middleware/auth";
import { taskSchema } from "@/schemas/task.schema";
import { buildTaskIncludeForViewer } from "@/types/task";
import { taskParamsSchema } from "../../params";

export const putTaskWorkspaceRequestSchema = z.object({
  organizationId: z.string().min(1).nullable().openapi({ example: "org_123" }),
});

const route = createRoute({
  method: "put",
  path: "/{id}/workspace",
  description:
    "Change task workspace. Only the task's owner may move it. A task without an owner needs an organization owner or admin and cannot move to a personal workspace.",
  tags: ["Tasks"],
  request: {
    params: taskParamsSchema,
    body: {
      content: {
        "application/json": {
          schema: putTaskWorkspaceRequestSchema,
        },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(taskSchema, "Change task workspace"),
    400: jsonErrorResponse("Bad Request"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
    409: jsonErrorResponse("Conflict"),
  },
});

/**
 * Moves every Job attached to a Task across every enabled Network inside the
 * caller's shared transaction, keeping the Task and all its Jobs atomic.
 */
export async function moveTaskJobs(
  tx: SharedDb,
  taskId: string,
  targetWorkspaceId: string,
): Promise<void> {
  const networks = networksThatAreOn();
  if (networks.length === 1 && networks[0] === "mainnet") {
    const mainnetTx = sharedTxAsNetworkDb(createNetworkScope("mainnet"), tx);
    if (mainnetTx) {
      await mainnetTx.job.updateMany({
        where: { taskId },
        data: {
          workspaceId: targetWorkspaceId,
          projectId: null,
        },
      });
      return;
    }
  }
  const updatedAt = new Date();
  for (const network of networks) {
    await tx.$executeRaw`
      UPDATE ${netTable(network, "Job")}
      SET "workspaceId" = ${targetWorkspaceId}::uuid,
          "projectId" = NULL,
          "updatedAt" = ${updatedAt}
      WHERE "taskId" = ${taskId}
    `;
  }
}

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { authContext } = c.var;
    const userContext = requireOwnerUserContext(authContext);
    const { id } = c.req.valid("param");
    const { organizationId: targetOrganizationId } = c.req.valid("json");
    const jobScope = requestJobScope(c.var.networkScope);

    const result = await serializableTransaction(async (tx) => {
      const movedTask = await requireTaskMoveAccess(userContext, id, tx);
      requireTaskNotParked(movedTask);

      const workspace = await tx.workspace.findUniqueOrThrow({
        where: { id: movedTask.workspaceId },
        select: { organizationId: true },
      });

      const workspaceChanged =
        targetOrganizationId !== workspace.organizationId;

      if (!workspaceChanged) {
        return {
          deliveryWorkspaceIds: [] as string[],
          task: await readWorkspaceMoveTaskResponse(jobScope, tx, id, () =>
            tx.task.findUniqueOrThrow({
              where: { id },
              include: taskJobProjectionInclude(
                buildTaskIncludeForViewer(
                  authContext,
                  movedTask.workspaceId,
                  c.var.workspaceContext?.workspaceId,
                ),
                jobScope,
              ),
            }),
          ),
        };
      }

      if (
        targetOrganizationId === null &&
        movedTask.visibility === TaskVisibility.PRIVATE
      ) {
        throw badRequest("Private Tasks cannot move to a personal workspace");
      }

      requireOwnerForPersonalWorkspace(movedTask, targetOrganizationId);

      // `null` targets the authenticated user's personal workspace.
      if (targetOrganizationId !== null) {
        await resolveMemberOrganizationById({
          id: targetOrganizationId,
          userId: userContext.userId,
          tx,
        });
      }

      const targetWorkspace = await resolveWorkspaceForContextOrNotFound(
        userContext.userId,
        targetOrganizationId ?? null,
        tx,
      );

      const calendarScopes = [
        {
          workspaceId: movedTask.workspaceId,
          projectIds: [movedTask.projectId],
        },
        {
          workspaceId: targetWorkspace.id,
          projectIds: [],
        },
      ].sort((left, right) =>
        left.workspaceId.localeCompare(right.workspaceId),
      );
      for (const scope of calendarScopes) {
        if (
          !(await lockCalendarScope(
            tx,
            scope.workspaceId,
            scope.projectIds,
            userContext.userId,
          ))
        ) {
          throw conflict("Task Calendar source changed during workspace move");
        }
      }
      // Acquire task spend-policy advisory lock BEFORE task row locks to keep
      // one global lock order with Spend Guard and task-event charges (no AB-BA).
      await lockTaskSpendPolicy(id, tx);
      if (!(await lockTaskRows(tx, [movedTask.id]))) {
        throw conflict("Task changed during workspace move");
      }
      const current = await requireTaskMoveAccess(userContext, id, tx);
      await requireSeoTaskExecutionUnchanged(tx, current, {
        workspaceId: targetWorkspace.id,
        projectId: null,
      });

      const existingLink = await tx.taskLink.findFirst({
        where: {
          OR: [{ fromTaskId: id }, { toTaskId: id }],
        },
        select: {
          id: true,
        },
      });

      if (existingLink) {
        throw conflict(
          "Cannot move a task with related tasks. Remove its links first.",
        );
      }

      // Sub-task Jobs and placement would split across workspaces (v1).
      if (
        current.parentTaskId ||
        (await tx.task.count({ where: { parentTaskId: id } })) > 0
      ) {
        throw conflict(
          "Cannot move a sub-task, or a task with sub-tasks, to another workspace.",
        );
      }

      // Pilot isolation: assignee must be usable in the target workspace
      // (global whitelist OR GRANTED early access). Blocks smuggling a
      // workspace-scoped coworker into another workspace via move.
      if (movedTask.assigneeId) {
        await requireTaskAssignableCoworker(
          movedTask.assigneeId,
          targetWorkspace.id,
          tx,
        );
        await assertWorkspaceThirdPartyTaskAddAllowed(
          {
            workspaceId: targetWorkspace.id,
            coworkerId: movedTask.assigneeId,
            actorKind: "user",
            network: jobScope?.network ?? "preprod",
          },
          tx,
        );
      }
      if (movedTask.assigneeSokoBotId) {
        await requireTaskAssignableSokoBot(
          movedTask.assigneeSokoBotId,
          targetWorkspace.id,
          tx,
        );
      }

      await tx.task.update({
        where: {
          id,
        },
        data: {
          workspaceId: targetWorkspace.id,
          projectId: null,
          // Never carry over old workspace credit caps or auto-approve flags across workspaces.
          maxCents: null,
          autoApproveSpendWithinCap: false,
        },
      });

      await moveTaskJobs(tx, id, targetWorkspace.id);

      return {
        deliveryWorkspaceIds: [movedTask.workspaceId, targetWorkspace.id],
        task: await readWorkspaceMoveTaskResponse(jobScope, tx, id, () =>
          tx.task.findUniqueOrThrow({
            where: { id },
            include: taskJobProjectionInclude(
              buildTaskIncludeForViewer(
                authContext,
                targetWorkspace.id,
                c.var.workspaceContext?.workspaceId,
              ),
              jobScope,
            ),
          }),
        ),
      };
    }, "Task changed by a concurrent request. Please retry.");
    await Promise.all(
      result.deliveryWorkspaceIds.map((workspaceId) =>
        deliverCalendarInvalidationsNow(workspaceId),
      ),
    );

    return ok(c, taskSchema.parse(mapTask(result.task, authContext)));
  });
}
