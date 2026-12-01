import { createRoute } from "@hono/zod-openapi";
import { requireAuthorizedUserContext } from "@/helpers/coworker-user-context-binding";
import { notFound } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import {
  type OpenAPIHonoWithAuth,
  withCoworkerContextHeaderParameters,
} from "@/lib/hono";
import {
  projectTrendPostDetailSchema,
  projectTrendPostParamsSchema,
} from "@/schemas/project-trends.schema";
import { getProjectTrendPostDetail } from "@/services/trend-query.service";

import { requireWorkspaceProject } from "../../../access";

const route = withCoworkerContextHeaderParameters(
  createRoute({
    method: "get",
    path: "/{id}/trends/posts/{postId}",
    operationId: "getProjectTrendPost",
    tags: ["Projects"],
    description:
      "Returns full detail for one breakout post visible to this Project, including its extracted pattern and transcript when available. Pure read.",
    request: { params: projectTrendPostParamsSchema },
    responses: {
      200: jsonSuccessResponse(
        projectTrendPostDetailSchema,
        "Trend post detail",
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
    const { id, postId } = c.req.valid("param");
    const { projectId } = await requireWorkspaceProject(c, id, userId);
    const detail = await getProjectTrendPostDetail(projectId, postId);
    if (!detail) {
      throw notFound("Trend post not found");
    }
    return ok(c, projectTrendPostDetailSchema.parse(detail));
  });
}
