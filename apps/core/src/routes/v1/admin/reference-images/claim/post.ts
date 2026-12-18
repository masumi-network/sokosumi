import { createRoute } from "@hono/zod-openapi";

import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireAdminAuthContext } from "@/middleware/auth";
import {
  adminReferenceImageClaimBodySchema,
  adminReferenceImageListSchema,
} from "@/schemas/admin-reference-image.schema";
import { claimReferenceImagesForReview } from "@/services/reference-library-review.service";

const route = createRoute({
  method: "post",
  path: "/claim",
  operationId: "claimAdminReferenceImages",
  description:
    "Lease the next pending reference images to the caller for 15 minutes; the caller's own unexpired cards come first (admin only).",
  tags: ["Admin"],
  request: {
    body: {
      content: {
        "application/json": { schema: adminReferenceImageClaimBodySchema },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(
      adminReferenceImageListSchema,
      "The cards leased to the caller, in review order",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    422: jsonErrorResponse("Unprocessable Entity - validation failed"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { userId } = requireAdminAuthContext(c.var.authContext);
    const cards = await claimReferenceImagesForReview({
      userId,
      ...c.req.valid("json"),
    });
    return ok(c, adminReferenceImageListSchema.parse(cards));
  });
}
