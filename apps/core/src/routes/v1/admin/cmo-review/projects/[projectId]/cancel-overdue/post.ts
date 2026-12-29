import { createRoute } from "@hono/zod-openapi";

import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireAdminAuthContext } from "@/middleware/auth";
import {
  adminCmoReviewCancelOverdueResponseSchema,
  adminCmoReviewProjectParamsSchema,
} from "@/schemas/admin-cmo-review.schema";
import { cancelAdminCmoReviewOverdue } from "@/services/cmo-admin-review-stuck.service";

const route = createRoute({
  method: "post",
  path: "/projects/{projectId}/cancel-overdue",
  operationId: "cancelAdminCmoReviewOverdue",
  description:
    "Cancel a CMO Project's overdue posts (scheduled, failed or missed, more than 15 minutes past their time) through Social's own cancel, so reconnecting an account does not send them all at once. At most 200 per call; `more` says to call again (admin only).",
  tags: ["Admin"],
  request: { params: adminCmoReviewProjectParamsSchema },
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
    const data = await cancelAdminCmoReviewOverdue({
      projectId: c.req.valid("param").projectId,
      adminUserId: admin.userId,
    });
    return ok(c, adminCmoReviewCancelOverdueResponseSchema.parse(data));
  });
}
