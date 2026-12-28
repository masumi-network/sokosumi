import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { hasAdminRole, requireUserAuthContext } from "@/middleware/auth";
import { requireOverviewShell } from "@/routes/v1/cmo/helpers";
import {
  cmoOverviewShellSchema,
  cmoProjectParamsSchema,
} from "@/schemas/cmo.schema";

const route = createRoute({
  method: "get",
  path: "/projects/{projectId}/shell",
  operationId: "getCmoOverviewShellForProject",
  tags: ["CMO"],
  description:
    "Lightweight overview shell for routine polling: skips full strategy/calendar, media, updates, brandBrain and brandMedia, returning revision tokens so callers only fetch changed slices.",
  request: { params: cmoProjectParamsSchema },
  responses: {
    200: jsonSuccessResponse(
      cmoOverviewShellSchema,
      "The lightweight overview shell of the Project's Cuso",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Cuso is not hired yet"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const auth = requireUserAuthContext(c.var.authContext);
    const { projectId } = c.req.valid("param");
    return ok(
      c,
      await requireOverviewShell(
        { userId: auth.userId, projectId },
        { canAdminRestart: hasAdminRole(auth.role) },
      ),
    );
  });
}
