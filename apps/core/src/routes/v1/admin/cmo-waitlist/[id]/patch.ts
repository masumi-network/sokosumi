import { createRoute, z } from "@hono/zod-openapi";

import { updateAdminCmoWaitlistEntry } from "@/helpers/cmo-waitlist";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  adminCmoWaitlistEntrySchema,
  updateAdminCmoWaitlistEntryRequestSchema,
} from "@/schemas/admin-cmo-waitlist.schema";

const route = createRoute({
  method: "patch",
  path: "/{id}",
  operationId: "updateAdminCmoWaitlistEntry",
  description:
    "Update a CMO.XYZ waitlist entry, adjust bonus spots, or promote to a VIP skip-the-waitlist invite (admin only).",
  tags: ["Admin"],
  request: {
    params: z.object({ id: z.uuid() }),
    body: {
      content: {
        "application/json": {
          schema: updateAdminCmoWaitlistEntryRequestSchema,
        },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(
      adminCmoWaitlistEntrySchema,
      "The updated waitlist entry",
    ),
    400: jsonErrorResponse("Bad Request"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
    409: jsonErrorResponse("Changed by another request; try again"),
    422: jsonErrorResponse("Unprocessable Entity - validation failed"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    const entry = await updateAdminCmoWaitlistEntry(id, body);
    return ok(c, adminCmoWaitlistEntrySchema.parse(entry));
  });
}
