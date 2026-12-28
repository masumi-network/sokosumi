import { createRoute } from "@hono/zod-openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { hasAdminRole, requireUserAuthContext } from "@/middleware/auth";
import {
  adsActions,
  metaBudgetConfig,
} from "@/routes/v1/cmo/projects/[projectId]/ads/helpers";
import { cmoProjectParamsSchema } from "@/schemas/cmo.schema";

const metaBudgetProjectRoute = createRoute({
  ...metaBudgetConfig,
  path: "/projects/{projectId}/ads/meta/budget",
  operationId: "setCmoMetaAdBudgetForProject",
  request: { ...metaBudgetConfig.request, params: cmoProjectParamsSchema },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(metaBudgetProjectRoute, async (c) => {
    const auth = requireUserAuthContext(c.var.authContext);
    const { projectId } = c.req.valid("param");
    return ok(
      c,
      await adsActions.metaBudget(
        { userId: auth.userId, projectId },
        c.req.valid("json"),
        { canAdminRestart: hasAdminRole(auth.role) },
      ),
    );
  });
}
