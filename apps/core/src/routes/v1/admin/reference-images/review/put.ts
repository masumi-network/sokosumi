import { createRoute } from "@hono/zod-openapi";

import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireAdminAuthContext } from "@/middleware/auth";
import {
  adminReferenceImageReviewBodySchema,
  adminReferenceImageReviewResultSchema,
} from "@/schemas/admin-reference-image.schema";
import { reviewReferenceImages } from "@/services/reference-library-review.service";

const route = createRoute({
  method: "put",
  path: "/review",
  operationId: "reviewAdminReferenceImages",
  description:
    "Set a review status on 1 to 100 reference images: keep, remove (out of the agent loop), unsure, back to pending, or restore (admin only).",
  tags: ["Admin"],
  request: {
    body: {
      content: {
        "application/json": { schema: adminReferenceImageReviewBodySchema },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(
      adminReferenceImageReviewResultSchema,
      "The status set and how many images it changed",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    422: jsonErrorResponse("Unprocessable Entity - validation failed"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { userId } = requireAdminAuthContext(c.var.authContext);
    const result = await reviewReferenceImages({
      userId,
      ...c.req.valid("json"),
    });
    return ok(c, adminReferenceImageReviewResultSchema.parse(result));
  });
}
