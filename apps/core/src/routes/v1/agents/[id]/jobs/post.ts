import { createRoute, z } from "@hono/zod-openapi";
import { createAgentJobForUser } from "@/helpers/job";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { created } from "@/helpers/response";
import {
  type OpenAPIHonoWithAuth,
  withOrganizationSlugHeaderParameter,
} from "@/lib/hono";
import { requireOwnerUserContext } from "@/middleware/auth";
import { requireWorkspaceContext } from "@/middleware/workspace";
import { createJobRequestSchema, jobSummarySchema } from "@/schemas/job.schema";
import { requireNotCmoProject } from "@/services/cmo-cuso.service";
import { flattenJob } from "@/types/job";

const params = z.object({
  id: z.string().openapi({
    param: { name: "id", in: "path" },
    example: "cmaeygqwa000e8i0s9s7wif8i",
  }),
});

const route = withOrganizationSlugHeaderParameter(
  createRoute({
    method: "post",
    path: "/{id}/jobs",
    description:
      "Create a new job for an agent. Session users only; assigned coworkers use POST /tasks/{id}/jobs.",
    tags: ["Agents"],
    request: {
      params,
      body: {
        content: {
          "application/json": {
            schema: createJobRequestSchema,
          },
        },
      },
    },
    responses: {
      201: jsonSuccessResponse(jobSummarySchema, "Job created successfully"),
      400: jsonErrorResponse("Bad Request"),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: jsonErrorResponse("Agent not found"),
      409: jsonErrorResponse("Conflict"),
      422: jsonErrorResponse("Unprocessable Entity"),
      500: jsonErrorResponse("Internal Server Error"),
      503: jsonErrorResponse(
        "Service Unavailable - Preprod is paused or its state could not be read",
      ),
    },
  }),
);

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    // Owner-only: coworker+context must not mint marketplace jobs that charge
    // another user's credits. Assigned coworkers create jobs via /tasks/{id}/jobs.
    const userContext = requireOwnerUserContext(c.var.authContext);
    const workspaceContext = requireWorkspaceContext(c.var.workspaceContext);
    const { id: agentId } = c.req.valid("param");
    const { maxCredits, inputData, inputSchema, name, projectId } =
      c.req.valid("json");

    if (projectId) {
      await requireNotCmoProject(projectId, workspaceContext.workspaceId);
    }

    const job = await createAgentJobForUser({
      scope: c.var.networkScope,
      owner: {
        ownerId: userContext.userId,
        organizationId: userContext.organizationId,
        workspaceId: workspaceContext.workspaceId,
      },
      creator: { kind: "user", userId: userContext.userId },
      agentInput: {
        agentId,
        inputData,
        inputSchema,
        maxCredits,
        name,
        projectId,
      },
    });

    return created(
      c,
      jobSummarySchema.parse(
        flattenJob({ ...job, network: c.var.networkScope.network }),
      ),
    );
  });
}
