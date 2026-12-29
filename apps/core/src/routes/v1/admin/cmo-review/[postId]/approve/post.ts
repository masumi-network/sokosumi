import { createRoute } from "@hono/zod-openapi";

import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireAdminAuthContext } from "@/middleware/auth";
import {
  adminCmoReviewApproveRequestSchema,
  adminCmoReviewApproveResponseSchema,
  adminCmoReviewPostParamsSchema,
} from "@/schemas/admin-cmo-review.schema";
import {
  approveAdminCmoReviewPost,
  resolveReviewActor,
} from "@/services/cmo-admin-review.service";

const route = createRoute({
  method: "post",
  path: "/{postId}/approve",
  operationId: "approveAdminCmoReviewPost",
  description:
    "Approve an upcoming CMO social post as Alexa-In-The-Loop reviewed (admin only). The body is optional; its `reason` is kept on the post's review history with who approved (the review agent for an API key or OAuth token, the person for a browser session). Closes the post's human call.",
  tags: ["Admin"],
  request: {
    params: adminCmoReviewPostParamsSchema,
    body: {
      required: false,
      content: {
        "application/json": { schema: adminCmoReviewApproveRequestSchema },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(
      adminCmoReviewApproveResponseSchema,
      "Post approved by Alexa",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found - social post not found"),
    409: jsonErrorResponse(
      "Conflict - post cannot be approved or changed concurrently",
    ),
    422: jsonErrorResponse("Unprocessable Entity - validation failed"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const admin = requireAdminAuthContext(c.var.authContext);
    const { postId } = c.req.valid("param");
    const body = c.req.valid("json") ?? {};
    const data = await approveAdminCmoReviewPost(postId, {
      actor: await resolveReviewActor(admin),
      reason: body.reason,
    });
    return ok(c, adminCmoReviewApproveResponseSchema.parse(data));
  });
}
