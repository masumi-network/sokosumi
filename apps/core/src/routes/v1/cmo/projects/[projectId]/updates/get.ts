import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { requireUpdates } from "@/routes/v1/cmo/helpers";
import {
  cmoProjectParamsSchema,
  cmoUpdatesQuerySchema,
  cmoUpdatesSchema,
} from "@/schemas/cmo.schema";

const route = createRoute({
  method: "get",
  path: "/projects/{projectId}/updates",
  operationId: "getCmoUpdatesForProject",
  tags: ["CMO"],
  description:
    "Paginated report cards from Cuso's shared room with their post and media attachments.",
  request: {
    params: cmoProjectParamsSchema,
    query: cmoUpdatesQuerySchema,
  },
  responses: {
    200: jsonSuccessResponse(
      cmoUpdatesSchema,
      "Paginated report updates from the Project's Cuso",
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
    const { limit, before, beforeId } = c.req.valid("query");
    return ok(
      c,
      await requireUpdates(
        { userId, projectId },
        { limit, before: before ? new Date(before) : undefined, beforeId },
      ),
    );
  });
}
