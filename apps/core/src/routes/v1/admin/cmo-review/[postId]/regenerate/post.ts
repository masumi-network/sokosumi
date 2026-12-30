import { createRoute } from "@hono/zod-openapi";

import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireAdminAuthContext } from "@/middleware/auth";
import {
  adminCmoReviewPostParamsSchema,
  adminCmoReviewRegenerateRequestSchema,
  adminCmoReviewRegenerateResponseSchema,
} from "@/schemas/admin-cmo-review.schema";
import {
  regenerateAdminCmoReviewPost,
  resolveReviewActor,
} from "@/services/cmo-admin-review.service";

const route = createRoute({
  method: "post",
  path: "/{postId}/regenerate",
  operationId: "regenerateAdminCmoReviewPost",
  description:
    "Send an upcoming CMO social post back for copy and/or visual regeneration with an optional direction note (admin only). The platform pays for the remake, and it is not scheduled until an admin approves it.",
  tags: ["Admin"],
  request: {
    params: adminCmoReviewPostParamsSchema,
    body: {
      content: {
        "application/json": {
          schema: adminCmoReviewRegenerateRequestSchema,
        },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(
      adminCmoReviewRegenerateResponseSchema,
      "Post queued for regeneration",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found - social post not found"),
    409: jsonErrorResponse(
      "Conflict - post cannot be regenerated or changed concurrently",
    ),
    422: jsonErrorResponse("Unprocessable Entity - validation failed"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const admin = requireAdminAuthContext(c.var.authContext);
    const { postId } = c.req.valid("param");
    const body = c.req.valid("json");
    const data = await regenerateAdminCmoReviewPost(postId, {
      ...body,
      actor: await resolveReviewActor(admin),
    });
    return ok(c, adminCmoReviewRegenerateResponseSchema.parse(data));
  });
}
