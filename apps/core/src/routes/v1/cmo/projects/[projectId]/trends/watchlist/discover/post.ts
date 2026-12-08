import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { rethrow } from "@/routes/v1/cmo/helpers";
import { cmoProjectParamsSchema } from "@/schemas/cmo.schema";
import {
  projectTrendDiscoverRequestSchema,
  projectTrendDiscoverResponseSchema,
} from "@/schemas/project-trends.schema";
import { requireCuso } from "@/services/cmo-cuso.service";
import {
  listProjectTrendSources,
  MAX_PROJECT_TREND_SOURCES,
  seedProjectTrendWatchlist,
} from "@/services/trend-watchlist.service";

const route = createRoute({
  method: "post",
  path: "/projects/{projectId}/trends/watchlist/discover",
  operationId: "discoverCmoTrendWatchlistForProject",
  tags: ["CMO"],
  description:
    "Auto-populates this Cuso's Trend Radar watchlist from tracked competitors, curated niche seeds, and live search for relevant category creators, then returns the updated watchlist.",
  request: {
    params: cmoProjectParamsSchema,
    body: {
      required: false,
      content: {
        "application/json": {
          schema: projectTrendDiscoverRequestSchema,
        },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(
      projectTrendDiscoverResponseSchema,
      "Discovered accounts and updated Trend Radar watchlist",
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
    const body = c.req.valid("json");
    const seeded = await seedProjectTrendWatchlist(projectId, {
      discover: true,
      onlyIfNeverSeeded: body?.onlyIfNeverSeeded === true,
    });
    const sources = await listProjectTrendSources(projectId);
    return ok(
      c,
      projectTrendDiscoverResponseSchema.parse({
        added: seeded.added,
        sources,
        maxSources: MAX_PROJECT_TREND_SOURCES,
        remainingSlots: Math.max(0, MAX_PROJECT_TREND_SOURCES - sources.length),
      }),
    );
  });
}
