import { createRoute } from "@hono/zod-openapi";

import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireAdminAuthContext } from "@/middleware/auth";
import {
  adminCmoReviewQueueQuerySchema,
  adminCmoReviewQueueResponseSchema,
} from "@/schemas/admin-cmo-review.schema";
import { listAdminCmoReviewQueue } from "@/services/cmo-admin-review.service";

const route = createRoute({
  method: "get",
  path: "/queue",
  operationId: "listAdminCmoReviewQueue",
  description:
    "List pending unreviewed upcoming CMO social posts across all live CMO workspaces for Alexa-In-The-Loop quality review (admin only).",
  tags: ["Admin"],
  request: {
    query: adminCmoReviewQueueQuerySchema,
  },
  responses: {
    200: jsonSuccessResponse(
      adminCmoReviewQueueResponseSchema,
      "Pending CMO posts awaiting human review",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    422: jsonErrorResponse("Unprocessable Entity - validation failed"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    requireAdminAuthContext(c.var.authContext);
    const query = c.req.valid("query");
    const data = await listAdminCmoReviewQueue({
      projectId: query.projectId,
      provider: query.provider,
      limit: query.limit,
      offset: query.offset,
    });
    return ok(c, adminCmoReviewQueueResponseSchema.parse(data));
  });
}
