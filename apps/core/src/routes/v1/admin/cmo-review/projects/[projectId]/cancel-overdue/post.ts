import { createRoute } from "@hono/zod-openapi";

import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireAdminAuthContext } from "@/middleware/auth";
import {
  adminCmoReviewCancelOverdueRequestSchema,
  adminCmoReviewCancelOverdueResponseSchema,
  adminCmoReviewProjectParamsSchema,
} from "@/schemas/admin-cmo-review.schema";
import { cancelAdminCmoReviewOverdue } from "@/services/cmo-admin-review-stuck.service";

const route = createRoute({
  method: "post",
  path: "/projects/{projectId}/cancel-overdue",
  operationId: "cancelAdminCmoReviewOverdue",
  description:
    "Cancel a CMO Project's overdue posts (scheduled, failed or missed, more than 15 minutes past their time) through Social's own cancel, so reconnecting an account does not send them all at once. Only posts scheduled before `scheduledBefore`, at most `count` (200 per call), never the `skipIds`; `more` says to call again (admin only).",
  tags: ["Admin"],
  request: {
    params: adminCmoReviewProjectParamsSchema,
    body: {
      required: false,
      content: {
        "application/json": {
          schema: adminCmoReviewCancelOverdueRequestSchema,
        },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(
      adminCmoReviewCancelOverdueResponseSchema,
      "How many posts were canceled",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    422: jsonErrorResponse("Unprocessable Entity - validation failed"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const admin = requireAdminAuthContext(c.var.authContext);
    const body = c.req.valid("json") ?? {};
    const data = await cancelAdminCmoReviewOverdue({
      projectId: c.req.valid("param").projectId,
      adminUserId: admin.userId,
      scheduledBefore: body.scheduledBefore
        ? new Date(body.scheduledBefore)
        : undefined,
      count: body.count,
      skipIds: body.skipIds,
    });
    return ok(c, adminCmoReviewCancelOverdueResponseSchema.parse(data));
  });
}
