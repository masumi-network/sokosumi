import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { created } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireAdminAuthContext } from "@/middleware/auth";
import { rethrow } from "@/routes/v1/cmo/helpers";
import {
  cmoAdminRestartResponseSchema,
  cmoProjectParamsSchema,
} from "@/schemas/cmo.schema";
import { restartCmoInPlace } from "@/services/cmo-hiring.service";

const route = createRoute({
  method: "post",
  path: "/projects/{projectId}/restart",
  operationId: "restartCmoForProject",
  tags: ["CMO"],
  description:
    "Platform admin only. Resets Brand Brain, marketing strategies, unsent social posts, and Cuso's runtime session and memory in place, then restarts onboarding from scratch while keeping the Project, Organization, subscription, credits, connected accounts, published posts, and current Cuso version.",
  request: { params: cmoProjectParamsSchema },
  responses: {
    201: jsonSuccessResponse(
      cmoAdminRestartResponseSchema,
      "Cuso onboarding restarted in place",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Admin access required"),
    404: jsonErrorResponse("Cuso is not hired yet"),
    409: jsonErrorResponse("Unable to restart Cuso"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { userId } = requireAdminAuthContext(c.var.authContext);
    const { projectId } = c.req.valid("param");
    const result = await restartCmoInPlace({
      adminUserId: userId,
      projectId,
    }).catch(rethrow);
    return created(c, cmoAdminRestartResponseSchema.parse(result));
  });
}
