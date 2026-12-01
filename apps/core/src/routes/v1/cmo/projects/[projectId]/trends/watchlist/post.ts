import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { created } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { rethrow } from "@/routes/v1/cmo/helpers";
import { cmoProjectParamsSchema } from "@/schemas/cmo.schema";
import {
  projectTrendSourceCreateSchema,
  projectTrendSourceSchema,
} from "@/schemas/project-trends.schema";
import { requireCuso } from "@/services/cmo-cuso.service";
import { addProjectTrendSource } from "@/services/trend-watchlist.service";

const route = createRoute({
  method: "post",
  path: "/projects/{projectId}/trends/watchlist",
  operationId: "addCmoTrendSourceForProject",
  tags: ["CMO"],
  description:
    "Adds a public social account or advertiser to this Cuso's Trend Radar watchlist (up to 15 sources per project). Idempotent when already watched.",
  request: {
    params: cmoProjectParamsSchema,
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
    404: jsonErrorResponse("Cuso is not hired yet"),
    409: jsonErrorResponse("Watchlist cap reached"),
    422: jsonErrorResponse("Invalid social handle, profile URL, or payload"),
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
