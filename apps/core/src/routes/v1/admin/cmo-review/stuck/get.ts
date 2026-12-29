import { createRoute } from "@hono/zod-openapi";

import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { adminCmoReviewStuckResponseSchema } from "@/schemas/admin-cmo-review.schema";
import { listAdminCmoReviewStuck } from "@/services/cmo-admin-review-stuck.service";

const route = createRoute({
  method: "get",
  path: "/stuck",
  operationId: "listAdminCmoReviewStuck",
  description:
    "CMO social posts that are not going out as planned, grouped per Project: scheduled but more than 15 minutes past their time, failed or missed, or held by the publisher (a social account to reconnect, an unpaid plan). Each group counts its reasons and its overdue posts (admin only).",
  tags: ["Admin"],
  responses: {
    200: jsonSuccessResponse(
      adminCmoReviewStuckResponseSchema,
      "Stuck posts per Project",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const data = await listAdminCmoReviewStuck();
    return ok(c, adminCmoReviewStuckResponseSchema.parse(data));
  });
}
