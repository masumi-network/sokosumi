import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { rethrow } from "@/routes/v1/cmo/helpers";
import { cmoProjectParamsSchema } from "@/schemas/cmo.schema";
import { projectTrendWatchlistSchema } from "@/schemas/project-trends.schema";
import { requireCuso } from "@/services/cmo-cuso.service";
import {
  listProjectTrendSources,
  MAX_PROJECT_TREND_SOURCES,
} from "@/services/trend-watchlist.service";

const route = createRoute({
  method: "get",
  path: "/projects/{projectId}/trends/watchlist",
  operationId: "getCmoTrendWatchlistForProject",
  tags: ["CMO"],
  description:
    "Lists the social accounts watched by this Cuso's Trend Radar, along with the per-project cap and remaining slots. Pure read.",
  request: { params: cmoProjectParamsSchema },
  responses: {
    200: jsonSuccessResponse(
      projectTrendWatchlistSchema,
      "Project Trend Radar watchlist",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Cuso is not hired yet"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { userId } = requireUserAuthContext(c.var.authContext);
    const { projectId } = await requireCuso({
      userId,
      projectId: c.req.valid("param").projectId,
    }).catch(rethrow);
    const sources = await listProjectTrendSources(projectId);
    return ok(
      c,
      projectTrendWatchlistSchema.parse({
        sources,
        maxSources: MAX_PROJECT_TREND_SOURCES,
        remainingSlots: Math.max(0, MAX_PROJECT_TREND_SOURCES - sources.length),
      }),
    );
  });
}
