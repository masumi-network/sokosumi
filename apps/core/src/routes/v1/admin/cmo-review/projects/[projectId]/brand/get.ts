import { createRoute } from "@hono/zod-openapi";

import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  adminCmoReviewBrandResponseSchema,
  adminCmoReviewProjectParamsSchema,
} from "@/schemas/admin-cmo-review.schema";
import { readAdminCmoReviewBrand } from "@/services/cmo-admin-review-brand.service";

const route = createRoute({
  method: "get",
  path: "/projects/{projectId}/brand",
  operationId: "getAdminCmoReviewBrand",
  description:
    "The brand facts a reviewer checks a post against: website, brief, Brand Brain summary and voice, the approved month's summary and goals, and the customer's standing decisions and preferences from Cuso's memory (admin only).",
  tags: ["Admin"],
  request: { params: adminCmoReviewProjectParamsSchema },
  responses: {
    200: jsonSuccessResponse(
      adminCmoReviewBrandResponseSchema,
      "Brand facts for the Project",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found - Project not found"),
    422: jsonErrorResponse("Unprocessable Entity - validation failed"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const data = await readAdminCmoReviewBrand(c.req.valid("param").projectId);
    return ok(c, adminCmoReviewBrandResponseSchema.parse(data));
  });
}
