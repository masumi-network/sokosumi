import { createRoute } from "@hono/zod-openapi";

import { createAdminCmoWaitlistEntry } from "@/helpers/cmo-waitlist";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  adminCmoWaitlistEntrySchema,
  createAdminCmoWaitlistEntryRequestSchema,
} from "@/schemas/admin-cmo-waitlist.schema";

const route = createRoute({
  method: "post",
  path: "/",
  operationId: "createAdminCmoWaitlistEntry",
  description:
    "Add a person to the CMO.XYZ waitlist or generate a VIP skip-the-waitlist invite (admin only).",
  tags: ["Admin"],
  request: {
    body: {
      content: {
        "application/json": {
          schema: createAdminCmoWaitlistEntryRequestSchema,
        },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(
      adminCmoWaitlistEntrySchema,
      "The created waitlist or VIP invite entry",
    ),
    400: jsonErrorResponse("Bad Request"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found - waitlist table missing"),
    409: jsonErrorResponse("Conflict - email already exists"),
    422: jsonErrorResponse("Unprocessable Entity - validation failed"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const body = c.req.valid("json");
    const entry = await createAdminCmoWaitlistEntry(body);
    return ok(c, adminCmoWaitlistEntrySchema.parse(entry));
  });
}
