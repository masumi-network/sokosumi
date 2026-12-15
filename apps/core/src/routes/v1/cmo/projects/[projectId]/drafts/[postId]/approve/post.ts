import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { hasAdminRole, requireUserAuthContext } from "@/middleware/auth";
import { requireOverview, rethrow } from "@/routes/v1/cmo/helpers";
import {
  cmoDraftApproveSchema,
  cmoDraftParamsSchema,
  cmoOverviewSchema,
} from "@/schemas/cmo.schema";
import { approveCmoDraft } from "@/services/cmo-drafts.service";

const route = createRoute({
  method: "post",
  path: "/projects/{projectId}/drafts/{postId}/approve",
  operationId: "approveCmoDraftForProject",
  tags: ["CMO"],
  description:
    "The owner approves a Social post that waits for them. It goes out at its planned time, or in two minutes when it has none. A TikTok video needs `tikTokSettings` with the owner's confirmation and is posted at once; one TikTok does not take waits again. Refused when its network is not connected; the draft then stays as it is.",
  request: {
    params: cmoDraftParamsSchema,
    body: {
      required: true,
      content: { "application/json": { schema: cmoDraftApproveSchema } },
    },
  },
  responses: {
    200: jsonSuccessResponse(cmoOverviewSchema, "Draft approved"),
    400: jsonErrorResponse("Bad Request"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Cuso is not hired yet, or no such post"),
    409: jsonErrorResponse(
      "The post changed since it was shown, or it can no longer be changed",
    ),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const auth = requireUserAuthContext(c.var.authContext);
    const { projectId, postId } = c.req.valid("param");
    const { revision, tikTokSettings } = c.req.valid("json");
    await approveCmoDraft({
      userId: auth.userId,
      projectId,
      postId,
      revision,
      tikTokSettings,
    }).catch(rethrow);
    return ok(
      c,
      await requireOverview(
        { userId: auth.userId, projectId },
        { canAdminRestart: hasAdminRole(auth.role) },
      ),
    );
  });
}
