import { createRoute } from "@hono/zod-openapi";

import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { adminMailboxListSchema } from "@/schemas/mailbox.schema";
import { listConnectedMailboxes } from "@/services/mailbox-disconnect.service";

const route = createRoute({
  method: "get",
  path: "/",
  operationId: "listAdminMailboxes",
  tags: ["Admin"],
  description:
    "Connected Mailboxes of every Organization, by address, with those whose closing did not finish. Requires an interactive admin session that is not impersonating, read live; 404 while MAILBOX_DOMAIN is unset or the admin's email is unverified.",
  responses: {
    200: jsonSuccessResponse(adminMailboxListSchema, "Connected Mailboxes"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) =>
    ok(c, adminMailboxListSchema.parse(await listConnectedMailboxes())),
  );
}
