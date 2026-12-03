import { createRoute } from "@hono/zod-openapi";

import { listAdminCmoWaitlist } from "@/helpers/cmo-waitlist";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { adminCmoWaitlistListSchema } from "@/schemas/admin-cmo-waitlist.schema";

const route = createRoute({
  method: "get",
  path: "/",
  operationId: "listAdminCmoWaitlist",
  description:
    "List CMO.XYZ waitlist signups, referrals, Cuso cards, and VIP invites from the Sokosumi waitlist table (admin only).",
  tags: ["Admin"],
  responses: {
    200: jsonSuccessResponse(
      adminCmoWaitlistListSchema,
      "CMO waitlist summary and entries",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found - waitlist table missing"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const data = await listAdminCmoWaitlist();
    return ok(c, adminCmoWaitlistListSchema.parse(data));
  });
}
