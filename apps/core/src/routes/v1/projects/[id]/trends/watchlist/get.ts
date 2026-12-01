import { createRoute } from "@hono/zod-openapi";
import { requireAuthorizedUserContext } from "@/helpers/coworker-user-context-binding";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import {
  type OpenAPIHonoWithAuth,
  withCoworkerContextHeaderParameters,
} from "@/lib/hono";
import {
  projectTrendsParamsSchema,
  projectTrendWatchlistSchema,
} from "@/schemas/project-trends.schema";
import {
  listProjectTrendSources,
  MAX_PROJECT_TREND_SOURCES,
} from "@/services/trend-watchlist.service";

import { requireWorkspaceProject } from "../../access";

const route = withCoworkerContextHeaderParameters(
  createRoute({
    method: "get",
    path: "/{id}/trends/watchlist",
    operationId: "getProjectTrendWatchlist",
    tags: ["Projects"],
    description:
      "Lists the social accounts watched by this Project's Trend Radar, along with the per-project cap and remaining slots. Pure read.",
    request: { params: projectTrendsParamsSchema },
    responses: {
      200: jsonSuccessResponse(
        projectTrendWatchlistSchema,
        "Project Trend Radar watchlist",
      ),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: jsonErrorResponse("Not Found"),
    },
  }),
);

export default function mount(app: Pick<OpenAPIHonoWithAuth, "openapi">) {
  app.openapi(route, async (c) => {
    const { userId } = await requireAuthorizedUserContext(c.var.authContext);
    const { projectId } = await requireWorkspaceProject(
      c,
      c.req.valid("param").id,
      userId,
    );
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
