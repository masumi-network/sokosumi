import { createRoute } from "@hono/zod-openapi";

import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireAdminAuthContext } from "@/middleware/auth";
import {
  adminCmoReviewMediaReplaceRequestSchema,
  adminCmoReviewMediaReplaceResponseSchema,
  adminCmoReviewPostParamsSchema,
} from "@/schemas/admin-cmo-review.schema";
import { resolveReviewActor } from "@/services/cmo-admin-review.service";
import { replaceAdminCmoReviewMedia } from "@/services/cmo-admin-review-media.service";

const route = createRoute({
  method: "post",
  path: "/{postId}/media",
  operationId: "replaceAdminCmoReviewMedia",
  description:
    "Put an uploaded file (from `POST /{postId}/media/upload`) on the post in place of its media, or of the item at `index` (admin only). The change, its reason and who made it are kept on the review history. New media is unreviewed: an approved post goes back to the queue, unless a signed-in person replaced it, which counts as their approval. A remake still running is dropped and the post waits for review.",
  tags: ["Admin"],
  request: {
    params: adminCmoReviewPostParamsSchema,
    body: {
      required: true,
      content: {
        "application/json": {
          schema: adminCmoReviewMediaReplaceRequestSchema,
        },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(
      adminCmoReviewMediaReplaceResponseSchema,
      "Media replaced",
    ),
    400: jsonErrorResponse("Bad Request - the network does not take this file"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found - post or uploaded file not found"),
    409: jsonErrorResponse(
      "Conflict - the post takes no new media or changed concurrently",
    ),
    413: jsonErrorResponse("Payload Too Large"),
    422: jsonErrorResponse("Unprocessable Entity - validation failed"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const admin = requireAdminAuthContext(c.var.authContext);
    const data = await replaceAdminCmoReviewMedia({
      postId: c.req.valid("param").postId,
      ...c.req.valid("json"),
      actor: await resolveReviewActor(admin),
    });
    return ok(c, adminCmoReviewMediaReplaceResponseSchema.parse(data));
  });
}
