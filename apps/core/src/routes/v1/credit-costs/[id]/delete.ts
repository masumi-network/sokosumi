import { createRoute, z } from "@hono/zod-openapi";

import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import { deleteRate } from "@/lib/agent-catalog/admin";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireInteractiveAdminAuthContext } from "@/middleware/auth";
import {
  creditCostSchema,
  mapCreditCostForApi,
} from "@/schemas/credit-cost.schema";

const paramsSchema = z.object({
  id: z.string().openapi({
    param: { name: "id", in: "path" },
    example: "clxx123",
  }),
});

const route = createRoute({
  method: "delete",
  path: "/{id}",
  description: "Delete a credit cost (admin only)",
  tags: ["Credit Costs"],
  request: {
    params: paramsSchema,
  },
  responses: {
    200: jsonSuccessResponse(creditCostSchema, "Delete credit cost"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    requireInteractiveAdminAuthContext(c.var.authContext);
    const { id } = c.req.valid("param");

    const deleted = await deleteRate(c.var.networkScope, id);
    return ok(c, creditCostSchema.parse(mapCreditCostForApi(deleted)));
  });
}
