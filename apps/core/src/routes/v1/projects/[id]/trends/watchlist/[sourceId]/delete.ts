import { createRoute } from "@hono/zod-openapi";
import { requireAuthorizedUserContext } from "@/helpers/coworker-user-context-binding";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import {
  type OpenAPIHonoWithAuth,
  withCoworkerContextHeaderParameters,
} from "@/lib/hono";
import {
  projectTrendSourceParamsSchema,
  projectTrendSourceRemovedSchema,
} from "@/schemas/project-trends.schema";
import { removeProjectTrendSource } from "@/services/trend-watchlist.service";

import { requireWorkspaceProject } from "../../../access";

const route = withCoworkerContextHeaderParameters(
  createRoute({
    method: "delete",
    path: "/{id}/trends/watchlist/{sourceId}",
    operationId: "removeProjectTrendSource",
    tags: ["Projects"],
    description:
      "Removes a watched source from this Project's Trend Radar watchlist. Global cached account data is preserved and the source can be re-added later.",
    request: { params: projectTrendSourceParamsSchema },
    responses: {
      200: jsonSuccessResponse(
        projectTrendSourceRemovedSchema,
        "Trend source removed from watchlist",
      ),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: jsonErrorResponse("Not Found"),
      409: jsonErrorResponse("CMO project is read-only"),
    },
  }),
);

export default function mount(app: Pick<OpenAPIHonoWithAuth, "openapi">) {
  app.openapi(route, async (c) => {
    const { userId } = await requireAuthorizedUserContext(c.var.authContext);
    const { id, sourceId } = c.req.valid("param");
    const { projectId } = await requireWorkspaceProject(c, id, userId);
    const removed = await removeProjectTrendSource(projectId, sourceId);
    return ok(c, projectTrendSourceRemovedSchema.parse(removed));
  });
}
