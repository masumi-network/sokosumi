import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { rethrow } from "@/routes/v1/cmo/helpers";
import { cmoProjectParamsSchema } from "@/schemas/cmo.schema";
import { projectTrendRefreshResponseSchema } from "@/schemas/project-trends.schema";
import { requireCuso } from "@/services/cmo-cuso.service";
import { refreshProjectTrendAccounts } from "@/services/trend-ingestion.service";

const REFRESH_WALL_CLOCK_BUDGET_MS = 45_000;
const REFRESH_MAX_EXTRACTIONS = 5;

const route = createRoute({
  method: "post",
  path: "/projects/{projectId}/trends/refresh",
  operationId: "refreshCmoTrendsForProject",
  tags: ["CMO"],
  description:
    "Runs a bounded, cooldown-gated refresh across this Cuso's watched Trend Radar accounts, scoring breakouts and extracting patterns.",
  request: { params: cmoProjectParamsSchema },
  responses: {
    200: jsonSuccessResponse(
      projectTrendRefreshResponseSchema,
      "Trend Radar refresh summary",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Cuso is not hired yet"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { userId } = requireUserAuthContext(c.var.authContext);
    const { projectId } = await requireCuso({
      userId,
      projectId: c.req.valid("param").projectId,
    }).catch(rethrow);
    const deadlineMs = Date.now() + REFRESH_WALL_CLOCK_BUDGET_MS;
    const summary = await refreshProjectTrendAccounts(projectId, {
      maxExtractionsPerRun: REFRESH_MAX_EXTRACTIONS,
      shouldContinue: () => Date.now() < deadlineMs,
    });
    return ok(c, projectTrendRefreshResponseSchema.parse(summary));
  });
}
