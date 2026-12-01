import { createRoute } from "@hono/zod-openapi";
import { requireAuthorizedUserContext } from "@/helpers/coworker-user-context-binding";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { created } from "@/helpers/response";
import {
  type OpenAPIHonoWithAuth,
  withCoworkerContextHeaderParameters,
} from "@/lib/hono";
import {
  projectTrendSourceCreateSchema,
  projectTrendSourceSchema,
  projectTrendsParamsSchema,
} from "@/schemas/project-trends.schema";
import { addProjectTrendSource } from "@/services/trend-watchlist.service";

import { requireWorkspaceProject } from "../../access";

const route = withCoworkerContextHeaderParameters(
  createRoute({
    method: "post",
    path: "/{id}/trends/watchlist",
    operationId: "addProjectTrendSource",
    tags: ["Projects"],
    description:
      "Adds a public social account or advertiser to the Project's Trend Radar watchlist (up to 15 sources per project). Idempotent when already watched.",
    request: {
      params: projectTrendsParamsSchema,
      body: {
        required: true,
        content: {
          "application/json": { schema: projectTrendSourceCreateSchema },
        },
      },
    },
    responses: {
      201: jsonSuccessResponse(
        projectTrendSourceSchema,
        "Trend source added to watchlist",
      ),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: jsonErrorResponse("Not Found"),
      409: jsonErrorResponse(
        "Watchlist cap reached or CMO project is read-only",
      ),
      422: jsonErrorResponse("Invalid social handle, profile URL, or payload"),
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
    const body = c.req.valid("json");
    const source = await addProjectTrendSource({
      projectId,
      platform: body.platform,
      handle: body.handle,
      role: body.role,
      addedBy: "member",
      displayName: body.displayName,
      profileUrl: body.profileUrl,
      nicheKey: body.nicheKey,
    });
    return created(c, projectTrendSourceSchema.parse(source));
  });
}
