import { createRoute } from "@hono/zod-openapi";
import { requireAuthorizedUserContext } from "@/helpers/coworker-user-context-binding";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import {
  type OpenAPIHonoWithAuth,
  withCoworkerContextHeaderParameters,
} from "@/lib/hono";
import {
  projectTrendBreakoutsQuerySchema,
  projectTrendBreakoutsResponseSchema,
  projectTrendsParamsSchema,
} from "@/schemas/project-trends.schema";
import {
  listProjectBreakouts,
  listProjectRisingFormats,
} from "@/services/trend-query.service";

import { requireWorkspaceProject } from "../../access";

const route = withCoworkerContextHeaderParameters(
  createRoute({
    method: "get",
    path: "/{id}/trends/breakouts",
    operationId: "listProjectTrendBreakouts",
    tags: ["Projects"],
    description:
      "Returns structured breakout posts and cross-account rising format clusters visible to this Project's Trend Radar. Pure read.",
    request: {
      params: projectTrendsParamsSchema,
      query: projectTrendBreakoutsQuerySchema,
    },
    responses: {
      200: jsonSuccessResponse(
        projectTrendBreakoutsResponseSchema,
        "Breakout posts and rising formats",
      ),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: jsonErrorResponse("Not Found"),
      422: jsonErrorResponse("Invalid query filters"),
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
