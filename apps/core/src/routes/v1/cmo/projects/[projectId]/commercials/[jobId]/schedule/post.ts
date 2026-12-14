import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { hasAdminRole, requireUserAuthContext } from "@/middleware/auth";
import { requireOverview, rethrow } from "@/routes/v1/cmo/helpers";
import {
  cmoCommercialParamsSchema,
  cmoOverviewSchema,
  cmoScheduleCommercialRequestSchema,
} from "@/schemas/cmo.schema";
import { scheduleCmoCommercial } from "@/services/cmo-commercials.service";

const route = createRoute({
  method: "post",
  path: "/projects/{projectId}/commercials/{jobId}/schedule",
  operationId: "scheduleCmoCommercialForProject",
  tags: ["CMO"],
  description:
    "Schedules a completed weekly commercial video onto one or more connected video-capable channels (Instagram Reels, YouTube Shorts, X, TikTok). TikTok posts are never auto-published: they are created as NEEDS_APPROVAL drafts so the owner completes TikTok confirmation first.",
  request: {
    params: cmoCommercialParamsSchema,
    body: {
      required: true,
      content: {
        "application/json": { schema: cmoScheduleCommercialRequestSchema },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(
      cmoOverviewSchema,
      "Commercial scheduled onto the selected channels",
    ),
    400: jsonErrorResponse("Bad Request"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Cuso is not hired yet, or no such commercial"),
    409: jsonErrorResponse(
      "Commercial is not ready, a selected channel is not connected, or it is already scheduled there",
    ),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const auth = requireUserAuthContext(c.var.authContext);
    const { projectId, jobId } = c.req.valid("param");
    const { channels, scheduledAt, caption } = c.req.valid("json");
    await scheduleCmoCommercial({
      userId: auth.userId,
      projectId,
      jobId,
      channels,
      scheduledAt: scheduledAt ? new Date(scheduledAt) : undefined,
      caption,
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
