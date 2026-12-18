import { createRoute } from "@hono/zod-openapi";

import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireAdminAuthContext } from "@/middleware/auth";
import { adminReferenceImageSummarySchema } from "@/schemas/admin-reference-image.schema";
import { summarizeReferenceImageReview } from "@/services/reference-library-review.service";

const route = createRoute({
  method: "get",
  path: "/summary",
  operationId: "getAdminReferenceImageSummary",
  description:
    "Reference library review progress: counts by status and priority, images still in the agent loop, and the removal rate per priority (admin only).",
  tags: ["Admin"],
  responses: {
    200: jsonSuccessResponse(
      adminReferenceImageSummarySchema,
      "Review progress of the reference library",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    requireAdminAuthContext(c.var.authContext);
    return ok(
      c,
      adminReferenceImageSummarySchema.parse(
        await summarizeReferenceImageReview(),
      ),
    );
  });
}
