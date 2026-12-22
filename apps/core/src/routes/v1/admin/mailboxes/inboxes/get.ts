import { createRoute } from "@hono/zod-openapi";

import { getEnv } from "@/config/env";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { adminMailboxInboxListSchema } from "@/schemas/mailbox.schema";
import { listConnectableInboxes } from "@/services/mailbox-register.service";
import { refusalAs422, requireMailboxOperator } from "../context";

const route = createRoute({
  method: "get",
  path: "/inboxes",
  operationId: "listAdminMailboxInboxes",
  tags: ["Admin"],
  description:
    "Resend inboxes on the Mailbox domain that no Mailbox uses yet, without Cuso's. Requires an interactive admin session that is not impersonating; 404 while the Mailbox gate is closed. Waits on Resend.",
  responses: {
    200: jsonSuccessResponse(adminMailboxInboxListSchema, "Inboxes"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
    422: jsonErrorResponse("Unprocessable Entity - refused"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    requireMailboxOperator(c);
    const inboxes = await refusalAs422(() => listConnectableInboxes(getEnv()));
    return ok(c, adminMailboxInboxListSchema.parse(inboxes));
  });
}
