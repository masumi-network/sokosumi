import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { rethrow } from "@/routes/v1/cmo/helpers";
import { cmoProjectParamsSchema } from "@/schemas/cmo.schema";
import {
  projectTrendBreakoutsQuerySchema,
  projectTrendBreakoutsResponseSchema,
} from "@/schemas/project-trends.schema";
import { requireCuso } from "@/services/cmo-cuso.service";
import {
  listProjectBreakouts,
  listProjectRisingFormats,
} from "@/services/trend-query.service";

const route = createRoute({
  method: "get",
  path: "/projects/{projectId}/trends/breakouts",
  operationId: "listCmoTrendBreakoutsForProject",
  tags: ["CMO"],
  description:
    "Returns structured breakout posts and cross-account rising format clusters visible to this Cuso's Trend Radar. Pure read.",
  request: {
    params: cmoProjectParamsSchema,
    query: projectTrendBreakoutsQuerySchema,
  },
  responses: {
    200: jsonSuccessResponse(
      projectTrendBreakoutsResponseSchema,
      "Breakout posts and rising formats",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Cuso is not hired yet"),
    422: jsonErrorResponse("Invalid query filters"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { userId } = requireUserAuthContext(c.var.authContext);
    const { projectId } = await requireCuso({
      userId,
      projectId: c.req.valid("param").projectId,
    }).catch(rethrow);
    const query = c.req.valid("query");
    const includeNichePeers =
      query.includeNichePeers === undefined
        ? undefined
        : query.includeNichePeers === "true";

    const [breakouts, risingFormats] = await Promise.all([
      listProjectBreakouts(projectId, {
        platform: query.platform,
        hookType: query.hookType,
        formatArchetype: query.formatArchetype,
        scope: query.scope,
        windowDays: query.windowDays,
        limit: query.limit,
        includeNichePeers,
      }),
      listProjectRisingFormats(projectId, {
        platform: query.platform,
        scope: query.scope,
        includeNichePeers,
      }),
    ]);

    return ok(
      c,
      projectTrendBreakoutsResponseSchema.parse({ breakouts, risingFormats }),
    );
  });
}
