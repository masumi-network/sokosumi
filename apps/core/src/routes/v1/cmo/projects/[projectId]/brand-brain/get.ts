import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { requireBrandBrain } from "@/routes/v1/cmo/helpers";
import {
  cmoBrandBrainResponseSchema,
  cmoProjectParamsSchema,
} from "@/schemas/cmo.schema";

const route = createRoute({
  method: "get",
  path: "/projects/{projectId}/brand-brain",
  operationId: "getCmoBrandBrainForProject",
  tags: ["CMO"],
  description:
    "The Brand Brain of the Project's Cuso, as the overview carries it, without the month the overview reads beside it.",
  request: { params: cmoProjectParamsSchema },
  responses: {
    200: jsonSuccessResponse(
      cmoBrandBrainResponseSchema,
      "The Brand Brain of the Project's Cuso",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Cuso is not hired yet"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { userId } = requireUserAuthContext(c.var.authContext);
    const { projectId } = c.req.valid("param");
    return ok(c, await requireBrandBrain({ userId, projectId }));
  });
}
