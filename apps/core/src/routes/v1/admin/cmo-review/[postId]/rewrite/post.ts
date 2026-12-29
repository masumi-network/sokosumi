import { createRoute } from "@hono/zod-openapi";

import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireAdminAuthContext } from "@/middleware/auth";
import {
  adminCmoReviewPostParamsSchema,
  adminCmoReviewRewriteRequestSchema,
  adminCmoReviewRewriteResponseSchema,
} from "@/schemas/admin-cmo-review.schema";
import {
  resolveReviewActor,
  rewriteAdminCmoReviewPost,
} from "@/services/cmo-admin-review.service";

const route = createRoute({
  method: "post",
  path: "/{postId}/rewrite",
  operationId: "rewriteAdminCmoReviewPost",
  description:
    "Rewrite an upcoming CMO social post's copy or first comment and mark it Alexa-Approved in one step (admin only).",
  tags: ["Admin"],
  request: {
    params: adminCmoReviewPostParamsSchema,
    body: {
      content: {
        "application/json": {
          schema: adminCmoReviewRewriteRequestSchema,
        },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(
      adminCmoReviewRewriteResponseSchema,
      "Post rewritten and approved by Alexa",
    ),
    400: jsonErrorResponse(
      "Bad Request - text or first comment exceeds provider limits or is unsupported",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found - social post not found"),
    409: jsonErrorResponse(
      "Conflict - post cannot be rewritten or changed concurrently",
    ),
    422: jsonErrorResponse("Unprocessable Entity - validation failed"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const admin = requireAdminAuthContext(c.var.authContext);
    const { postId } = c.req.valid("param");
    const { text, firstComment, reason } = c.req.valid("json");
    const data = await rewriteAdminCmoReviewPost(postId, {
      text,
      firstComment,
      reason,
      actor: await resolveReviewActor(admin),
    });
    return ok(c, adminCmoReviewRewriteResponseSchema.parse(data));
  });
}
