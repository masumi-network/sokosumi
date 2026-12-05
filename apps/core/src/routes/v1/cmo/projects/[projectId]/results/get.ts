import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { rethrow } from "@/routes/v1/cmo/helpers";
import { cmoProjectParamsSchema, cmoResultsSchema } from "@/schemas/cmo.schema";
import { getCmoResults } from "@/services/cmo-results.service";

const route = createRoute({
  method: "get",
  path: "/projects/{projectId}/results",
  operationId: "getCmoResultsForProject",
  tags: ["CMO"],
  description:
    "28-day performance rollup for CMO's Results page: published social views, reactions, clicks, top posts, and cached Google Search Console totals.",
  request: { params: cmoProjectParamsSchema },
  responses: {
    200: jsonSuccessResponse(cmoResultsSchema, "CMO 28-day results summary"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not found"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { userId } = requireUserAuthContext(c.var.authContext);
    const { projectId } = c.req.valid("param");
    return ok(c, await getCmoResults({ userId, projectId }).catch(rethrow));
  });
}
