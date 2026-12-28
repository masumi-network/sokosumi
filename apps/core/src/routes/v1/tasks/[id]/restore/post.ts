import { createRoute } from "@hono/zod-openapi";

import { requireTaskWriteAccess } from "@/helpers/access-control";
import { deliverCalendarInvalidationsNow } from "@/helpers/calendar-invalidation";
import { requestJobScope } from "@/helpers/job-projection";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import { mapTask } from "@/helpers/task";
import {
  taskJobProjectionInclude,
  withTaskResponseJobs,
} from "@/helpers/task-job-projection";
import { retriedTransaction } from "@/lib/db/transaction";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireOwnerUserContext } from "@/middleware/auth";
import { taskSchema } from "@/schemas/task.schema";
import { taskAgentHeaders } from "@/schemas/task-agent-name";
import { restoreTaskRecord } from "@/services/task-domain-archive";
import { buildTaskIncludeForViewer } from "@/types/task";
import { taskParamsSchema } from "../../params";

const route = createRoute({
  method: "post",
  path: "/{id}/restore",
  description:
    "Restore an archived task. Same access as archive. A task that was Queued, Ready or waiting for a vendor grant comes back as a Draft without its Run at, so nothing runs until someone starts it again. Draft, Completed, Failed and Canceled tasks keep their status.",
  tags: ["Tasks"],
  request: {
    headers: taskAgentHeaders,
    params: taskParamsSchema,
  },
  responses: {
    200: jsonSuccessResponse(taskSchema, "Restore task"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
    409: jsonErrorResponse("Conflict"),
    422: jsonErrorResponse("Unprocessable Entity"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { authContext } = c.var;
    const userContext = requireOwnerUserContext(authContext);
    const { id } = c.req.valid("param");
    const agentName = c.req.valid("header")["x-sokosumi-agent-name"];
    const jobScope = requestJobScope(c.var.networkScope);

    const result = await retriedTransaction(async (tx) => {
      const archivedTask = await requireTaskWriteAccess(userContext, id, tx, {
        right: "manage",
        archived: true,
      });

      await restoreTaskRecord(
        tx,
        archivedTask,
        {
          kind: "user",
          userId: userContext.userId,
        },
        agentName,
      );

      return {
        task: await withTaskResponseJobs(
          await tx.task.findFirstOrThrow({
            where: { id },
            include: taskJobProjectionInclude(
              buildTaskIncludeForViewer(
                authContext,
                archivedTask.workspaceId,
                c.var.workspaceContext?.workspaceId,
              ),
              jobScope,
            ),
          }),
          jobScope,
          tx,
        ),
        workspaceId: archivedTask.workspaceId,
      };
    }, "Task changed while restoring it. Retry.");
    await deliverCalendarInvalidationsNow(result.workspaceId);

    return ok(c, taskSchema.parse(mapTask(result.task, authContext)));
  });
}
