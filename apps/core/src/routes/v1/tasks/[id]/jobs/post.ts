import { createRoute, z } from "@hono/zod-openapi";
import { requireTaskCollaboration } from "@/helpers/access-control";
import {
  requireTaskStatusChargeable,
  requireThirdPartyMainnetSpendAllowed,
} from "@/helpers/coworker-credit-safety";
import { forbidden } from "@/helpers/error";
import { createAgentJobForUser } from "@/helpers/job";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { created } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { isCoworkerAuthContext, isSokoBotAuthContext } from "@/middleware/auth";
import { jobSummarySchema } from "@/schemas/job.schema";
import { createTaskJobRequestSchema } from "@/schemas/task.schema";
import { flattenJob } from "@/types/job";

const paramsSchema = z.object({
  id: z.string().openapi({
    param: { name: "id", in: "path" },
    example: "tsk_123",
  }),
});

const route = createRoute({
  method: "post",
  path: "/{id}/jobs",
  description: "Add a job to a task",
  tags: ["Tasks"],
  request: {
    params: paramsSchema,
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
    requireThirdPartyMainnetSpendAllowed(authContext, c.var.networkScope);

    const { agentId, inputData, inputSchema, maxCredits, name } =
      c.req.valid("json");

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
      masumiDisputeWindowAuthContext: authContext,
    });

    return created(
      c,
      jobSummarySchema.parse(
        flattenJob({ ...job, network: c.var.networkScope.network }),
      ),
    );
  });
}
