import { createRoute } from "@hono/zod-openapi";

import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireAdminAuthContext } from "@/middleware/auth";
import {
  adminCmoReviewCancelResponseSchema,
  adminCmoReviewPostParamsSchema,
} from "@/schemas/admin-cmo-review.schema";
import { cancelAdminCmoReviewPost } from "@/services/cmo-admin-review-stuck.service";

const route = createRoute({
  method: "post",
  path: "/{postId}/cancel",
  operationId: "cancelAdminCmoReviewPost",
  description:
    "Cancel a CMO social post the way its owner would in Social: a draft, scheduled or needs-approval post is canceled, a failed or missed one dismissed (admin only). Canceling a canceled post is a no-op.",
  tags: ["Admin"],
  request: { params: adminCmoReviewPostParamsSchema },
  responses: {
    200: jsonSuccessResponse(
      adminCmoReviewCancelResponseSchema,
      "Post canceled",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found - social post not found"),
    409: jsonErrorResponse(
      "Conflict - post cannot be canceled or changed concurrently",
    ),
    422: jsonErrorResponse("Unprocessable Entity - validation failed"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const admin = requireAdminAuthContext(c.var.authContext);
    const { postId } = c.req.valid("param");
    const data = await cancelAdminCmoReviewPost({
      postId,
      adminUserId: admin.userId,
    });
    return ok(c, adminCmoReviewCancelResponseSchema.parse(data));
  });
}
