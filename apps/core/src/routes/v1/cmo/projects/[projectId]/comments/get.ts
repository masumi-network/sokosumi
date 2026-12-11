import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { requireComments } from "@/routes/v1/cmo/helpers";
import {
  cmoCommentsQuerySchema,
  cmoCommentsSchema,
  cmoProjectParamsSchema,
} from "@/schemas/cmo.schema";

const route = createRoute({
  method: "get",
  path: "/projects/{projectId}/comments",
  operationId: "getCmoCommentsForProject",
  tags: ["CMO"],
  description:
    "Paginated social comments Cuso answered or left for the owner across all connected channels, newest first.",
  request: {
    params: cmoProjectParamsSchema,
    query: cmoCommentsQuerySchema,
  },
  responses: {
    200: jsonSuccessResponse(
      cmoCommentsSchema,
      "Paginated handled social comments for the Project's Cuso",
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
    const { limit, cursor, network, status } = c.req.valid("query");
    return ok(
      c,
      await requireComments(
        { userId, projectId },
        { limit, cursor, network, status },
      ),
    );
  });
}
