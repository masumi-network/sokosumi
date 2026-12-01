import { createRoute } from "@hono/zod-openapi";
import { requireAuthorizedUserContext } from "@/helpers/coworker-user-context-binding";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import {
  type OpenAPIHonoWithAuth,
  withCoworkerContextHeaderParameters,
} from "@/lib/hono";
import {
  projectTrendRefreshResponseSchema,
  projectTrendsParamsSchema,
} from "@/schemas/project-trends.schema";
import { refreshProjectTrendAccounts } from "@/services/trend-ingestion.service";

import { requireWorkspaceProject } from "../../access";

const REFRESH_WALL_CLOCK_BUDGET_MS = 45_000;
const REFRESH_MAX_EXTRACTIONS = 5;

const route = withCoworkerContextHeaderParameters(
  createRoute({
    method: "post",
    path: "/{id}/trends/refresh",
    operationId: "refreshProjectTrends",
    tags: ["Projects"],
    description:
      "Runs a bounded, cooldown-gated refresh across this Project's watched Trend Radar accounts, scoring breakouts and extracting patterns.",
    request: { params: projectTrendsParamsSchema },
    responses: {
      200: jsonSuccessResponse(
        projectTrendRefreshResponseSchema,
        "Trend Radar refresh summary",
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
    const { projectId } = await requireWorkspaceProject(
      c,
      c.req.valid("param").id,
      userId,
    );
    const deadlineMs = Date.now() + REFRESH_WALL_CLOCK_BUDGET_MS;
    const summary = await refreshProjectTrendAccounts(projectId, {
      maxExtractionsPerRun: REFRESH_MAX_EXTRACTIONS,
      shouldContinue: () => Date.now() < deadlineMs,
    });
    return ok(c, projectTrendRefreshResponseSchema.parse(summary));
  });
}
