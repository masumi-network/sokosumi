import { createRoute } from "@hono/zod-openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { hasAdminRole, requireUserAuthContext } from "@/middleware/auth";
import {
  adsActions,
  createMetaConfig,
} from "@/routes/v1/cmo/projects/[projectId]/ads/helpers";
import { cmoProjectParamsSchema } from "@/schemas/cmo.schema";

const createMetaProjectRoute = createRoute({
  ...createMetaConfig,
  path: "/projects/{projectId}/ads/meta",
  operationId: "createCmoMetaCampaignForProject",
  request: { ...createMetaConfig.request, params: cmoProjectParamsSchema },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(createMetaProjectRoute, async (c) => {
    const auth = requireUserAuthContext(c.var.authContext);
    const { projectId } = c.req.valid("param");
    const body = c.req.valid("json");
    return ok(
      c,
      await adsActions.createMeta({ userId: auth.userId, projectId }, body, {
        canAdminRestart: hasAdminRole(auth.role),
      }),
    );
  });
}
