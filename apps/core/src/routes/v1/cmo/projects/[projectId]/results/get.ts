import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { rethrow } from "@/routes/v1/cmo/helpers";
import {
  cmoProjectParamsSchema,
  cmoResultsQuerySchema,
  cmoResultsSchema,
} from "@/schemas/cmo.schema";
import { getCmoResults } from "@/services/cmo-results.service";

const route = createRoute({
  method: "get",
  path: "/projects/{projectId}/results",
  operationId: "getCmoResultsForProject",
  tags: ["CMO"],
  description:
    "Performance rollup and daily before/after trend series for CMO's Results page: published social views, reactions, clicks, followers, top posts, and cached Google Search Console totals.",
  request: {
    params: cmoProjectParamsSchema,
    query: cmoResultsQuerySchema,
  },
  responses: {
    200: jsonSuccessResponse(cmoResultsSchema, "CMO results summary"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not found"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { userId } = requireUserAuthContext(c.var.authContext);
    const { projectId } = c.req.valid("param");
    const { days } = c.req.valid("query");
    const windowDays = days === "30" ? 30 : 90;
    return ok(
      c,
      await getCmoResults({ userId, projectId }, new Date(), {
        days: windowDays,
        interactive: true,
      }).catch(rethrow),
    );
  });
}
