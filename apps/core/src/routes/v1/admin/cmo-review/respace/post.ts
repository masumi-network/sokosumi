import { createRoute } from "@hono/zod-openapi";

import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireAdminAuthContext } from "@/middleware/auth";
import {
  adminCmoReviewRespaceRequestSchema,
  adminCmoReviewRespaceResponseSchema,
} from "@/schemas/admin-cmo-review.schema";
import { respaceCmoUpcomingPosts } from "@/services/cmo-post-respacing.service";

const route = createRoute({
  method: "post",
  path: "/respace",
  operationId: "respaceAdminCmoReviewPosts",
  description:
    "Plan, and with apply move, the upcoming CMO posts that crowd their brand's day: two posts on one network under 3 hours apart, or two pieces under an hour apart. Cross-posted copies move together; posts a person wrote, posts held for review, published posts and posts within 30 minutes of going out never move. A move changes the time only (status and approval stay) and is kept as a POST_RESCHEDULED Project event with the admin and the reason (admin only).",
  tags: ["Admin"],
  request: {
    body: {
      content: {
        "application/json": { schema: adminCmoReviewRespaceRequestSchema },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(
      adminCmoReviewRespaceResponseSchema,
      "The posts that move, and whether each moved",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    422: jsonErrorResponse("Unprocessable Entity - validation failed"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const admin = requireAdminAuthContext(c.var.authContext);
    const { projectId, apply } = c.req.valid("json");
    const data = await respaceCmoUpcomingPosts({
      projectId,
      apply,
      actorUserId: admin.userId,
    });
    return ok(c, adminCmoReviewRespaceResponseSchema.parse(data));
  });
}
