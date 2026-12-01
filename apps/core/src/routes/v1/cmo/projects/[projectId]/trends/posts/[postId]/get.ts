import { createRoute } from "@hono/zod-openapi";
import { notFound } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { rethrow } from "@/routes/v1/cmo/helpers";
import { projectTrendPostDetailSchema } from "@/schemas/project-trends.schema";
import { requireCuso } from "@/services/cmo-cuso.service";
import { getProjectTrendPostDetail } from "@/services/trend-query.service";

import { cmoTrendPostParamsSchema } from "../../params.js";

const route = createRoute({
  method: "get",
  path: "/projects/{projectId}/trends/posts/{postId}",
  operationId: "getCmoTrendPostForProject",
  tags: ["CMO"],
  description:
    "Returns full detail for one breakout post visible to this Cuso's Project, including its extracted pattern and transcript when available. Pure read.",
  request: { params: cmoTrendPostParamsSchema },
  responses: {
    200: jsonSuccessResponse(projectTrendPostDetailSchema, "Trend post detail"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Cuso is not hired yet, or trend post not found"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { userId } = requireUserAuthContext(c.var.authContext);
    const { projectId: rawProjectId, postId } = c.req.valid("param");
    const { projectId } = await requireCuso({
      userId,
      projectId: rawProjectId,
    }).catch(rethrow);
    const detail = await getProjectTrendPostDetail(projectId, postId);
    if (!detail) {
      throw notFound("Trend post not found");
    }
    return ok(c, projectTrendPostDetailSchema.parse(detail));
  });
}
