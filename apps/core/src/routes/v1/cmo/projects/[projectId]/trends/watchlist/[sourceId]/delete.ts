import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { rethrow } from "@/routes/v1/cmo/helpers";
import { projectTrendSourceRemovedSchema } from "@/schemas/project-trends.schema";
import { requireCuso } from "@/services/cmo-cuso.service";
import { removeProjectTrendSource } from "@/services/trend-watchlist.service";

import { cmoTrendSourceParamsSchema } from "../../params.js";

const route = createRoute({
  method: "delete",
  path: "/projects/{projectId}/trends/watchlist/{sourceId}",
  operationId: "removeCmoTrendSourceForProject",
  tags: ["CMO"],
  description:
    "Removes a watched source from this Cuso's Trend Radar watchlist. Global cached account data is preserved and the source can be re-added later.",
  request: { params: cmoTrendSourceParamsSchema },
  responses: {
    200: jsonSuccessResponse(
      projectTrendSourceRemovedSchema,
      "Trend source removed from watchlist",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Cuso is not hired yet, or trend source not found"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { userId } = requireUserAuthContext(c.var.authContext);
    const { projectId: rawProjectId, sourceId } = c.req.valid("param");
    const { projectId } = await requireCuso({
      userId,
      projectId: rawProjectId,
    }).catch(rethrow);
    const removed = await removeProjectTrendSource(projectId, sourceId);
    return ok(c, projectTrendSourceRemovedSchema.parse(removed));
  });
}
