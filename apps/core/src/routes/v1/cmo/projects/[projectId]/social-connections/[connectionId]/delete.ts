import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireFirstPartyUserAuthContext } from "@/middleware/auth";
import { rethrow } from "@/routes/v1/cmo/helpers";
import { mapProjectSocialConnectionServiceError } from "@/routes/v1/projects/[id]/social-connections/route-helpers";
import { cmoSocialConnectionParamsSchema } from "@/schemas/cmo.schema";
import { disconnectProjectSocialConnectionResponseSchema } from "@/schemas/project-social-connection.schema";
import { requireCuso } from "@/services/cmo-cuso.service";
import { disconnectProjectSocialConnection } from "@/services/project-social-connections.service";

const route = createRoute({
  method: "delete",
  path: "/projects/{projectId}/social-connections/{connectionId}",
  operationId: "disconnectCmoSocialConnectionForProject",
  tags: ["CMO"],
  description:
    "Disconnects a social account from the Cuso's Project, as `DELETE /v1/projects/{id}/social-connections/{connectionId}` does. An interactive session or a first-party app's token.",
  request: {
    params: cmoSocialConnectionParamsSchema,
  },
  responses: {
    200: jsonSuccessResponse(
      disconnectProjectSocialConnectionResponseSchema,
      "Project social connection disconnected",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Cuso or social connection not found"),
    409: jsonErrorResponse("Conflict"),
    422: jsonErrorResponse("Unprocessable Entity"),
    500: jsonErrorResponse("Internal Server Error"),
    503: jsonErrorResponse("Service Unavailable"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { userId } = requireFirstPartyUserAuthContext(c.var.authContext);
    const { projectId: targetProjectId, connectionId } = c.req.valid("param");
    const { projectId, workspaceId } = await requireCuso({
      userId,
      projectId: targetProjectId,
    }).catch(rethrow);

    try {
      const result = await disconnectProjectSocialConnection({
        projectId,
        workspaceId,
        userId,
        socialConnectionId: connectionId,
      });
      return ok(
        c,
        disconnectProjectSocialConnectionResponseSchema.parse({
          ...result.connection,
          providerRevocation: result.providerRevocation,
        }),
      );
    } catch (error) {
      return mapProjectSocialConnectionServiceError(error);
    }
  });
}
