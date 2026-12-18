import { createRoute } from "@hono/zod-openapi";

import {
  jsonErrorResponse,
  jsonPaginatedSuccessResponse,
} from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireAdminAuthContext } from "@/middleware/auth";
import {
  adminReferenceImageListQuerySchema,
  adminReferenceImageListSchema,
} from "@/schemas/admin-reference-image.schema";
import { listReferenceImagesForReview } from "@/services/reference-library-review.service";

const route = createRoute({
  method: "get",
  path: "/",
  operationId: "listAdminReferenceImages",
  description:
    "Page through the reference library by review status, priority, kind or scan flag, with signed image URLs (admin only).",
  tags: ["Admin"],
  request: {
    query: adminReferenceImageListQuerySchema,
  },
  responses: {
    200: jsonPaginatedSuccessResponse(
      adminReferenceImageListSchema,
      "Reference images with the total that match",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    422: jsonErrorResponse("Unprocessable Entity - validation failed"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    requireAdminAuthContext(c.var.authContext);
    const { data, pagination } = await listReferenceImagesForReview(
      c.req.valid("query"),
    );
    return ok(c, adminReferenceImageListSchema.parse(data), pagination);
  });
}
