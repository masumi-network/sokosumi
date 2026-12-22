import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { hasAdminRole, requireUserAuthContext } from "@/middleware/auth";
import { requireOverview, rethrow } from "@/routes/v1/cmo/helpers";
import {
  cmoOverviewSchema,
  cmoPostingModeSchema,
  cmoProjectParamsSchema,
} from "@/schemas/cmo.schema";
import { setCmoPostingMode } from "@/services/cmo-posting-mode.service";

const route = createRoute({
  method: "put",
  path: "/projects/{projectId}/posting-mode",
  operationId: "setCmoPostingModeForProject",
  tags: ["CMO"],
  description:
    "Owners and admins choose who posts. `self`: the owner posts by hand, and Core makes every post of the plan's social networks for the next seven days, pictures and videos included, and never sends them. `cuso`: Cuso posts on the connected accounts. Connecting a social account switches to `cuso` by itself.",
  request: {
    params: cmoProjectParamsSchema,
    body: {
      required: true,
      content: { "application/json": { schema: cmoPostingModeSchema } },
    },
  },
  responses: {
    200: jsonSuccessResponse(cmoOverviewSchema, "Posting mode saved"),
    400: jsonErrorResponse("Bad Request"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Cuso is not hired yet"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const auth = requireUserAuthContext(c.var.authContext);
    const { projectId } = c.req.valid("param");
    const { mode } = c.req.valid("json");
    await setCmoPostingMode({ userId: auth.userId, projectId, mode }).catch(
      rethrow,
    );
    return ok(
      c,
      await requireOverview(
        { userId: auth.userId, projectId },
        { canAdminRestart: hasAdminRole(auth.role) },
      ),
    );
  });
}
