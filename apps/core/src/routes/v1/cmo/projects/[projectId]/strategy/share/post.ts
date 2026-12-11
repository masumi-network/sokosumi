import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { rethrow } from "@/routes/v1/cmo/helpers";
import {
  cmoProjectParamsSchema,
  cmoStrategyShareSchema,
} from "@/schemas/cmo.schema";
import { requireCuso } from "@/services/cmo-cuso.service";
import { createCmoStrategyShare } from "@/services/cmo-strategy-share.service";

const route = createRoute({
  method: "post",
  path: "/projects/{projectId}/strategy/share",
  operationId: "createCmoStrategyShareForProject",
  tags: ["CMO"],
  description:
    "Returns a public, read-only CMO.XYZ share link for this Cuso's current marketing strategy.",
  request: { params: cmoProjectParamsSchema },
  responses: {
    200: jsonSuccessResponse(
      cmoStrategyShareSchema,
      "Public strategy share link",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Cuso or strategy not found"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { userId } = requireUserAuthContext(c.var.authContext);
    const { projectId } = await requireCuso({
      userId,
      projectId: c.req.valid("param").projectId,
    }).catch(rethrow);
    const share = await createCmoStrategyShare(projectId).catch(rethrow);
    return ok(c, cmoStrategyShareSchema.parse(share));
  });
}
