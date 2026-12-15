import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { hasAdminRole, requireUserAuthContext } from "@/middleware/auth";
import { requireOverview, rethrow } from "@/routes/v1/cmo/helpers";
import {
  cmoChannelModeRequestSchema,
  cmoChannelParamsSchema,
  cmoOverviewSchema,
  cmoProjectParamsSchema,
} from "@/schemas/cmo.schema";
import { setCmoChannelProductionMode } from "@/services/cmo-strategy.service";

const route = createRoute({
  method: "post",
  path: "/projects/{projectId}/channels/{channel}/mode",
  operationId: "setCmoChannelProductionModeForProject",
  tags: ["CMO"],
  description:
    "Owners and admins can require review of strategy posts on a network always or for the next seven days, or auto-publish future posts. Waiting posts still need approval. Also sets how an unconnected social channel is handled in the approved month: `manual` generates copy and visuals as drafts without OAuth, `dismissed` hides its placeholder cards, and `parked` returns to default connected-only placeholders. These three take social networks only.",
  request: {
    params: cmoProjectParamsSchema.extend(cmoChannelParamsSchema.shape),
    body: {
      required: true,
      content: {
        "application/json": { schema: cmoChannelModeRequestSchema },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(cmoOverviewSchema, "Channel mode updated"),
    400: jsonErrorResponse("Bad Request"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Cuso is not hired yet"),
    409: jsonErrorResponse("No strategy is approved yet"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const auth = requireUserAuthContext(c.var.authContext);
    const { projectId, channel } = c.req.valid("param");
    const { mode } = c.req.valid("json");
    await setCmoChannelProductionMode({
      userId: auth.userId,
      projectId,
      channel,
      mode,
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
