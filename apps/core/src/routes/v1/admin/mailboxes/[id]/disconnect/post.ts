import { createRoute } from "@hono/zod-openapi";

import { jsonErrorResponse } from "@/helpers/openapi";
import { empty } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireInteractiveAdminAuthContext } from "@/middleware/auth";
import {
  adminMailboxDisconnectBodySchema,
  mailboxIdParamsSchema,
} from "@/schemas/mailbox.schema";
import { disconnectMailbox } from "@/services/mailbox-disconnect.service";
import { recheckOperator } from "../../context";

const route = createRoute({
  method: "post",
  path: "/{id}/disconnect",
  operationId: "disconnectAdminMailbox",
  tags: ["Admin"],
  description:
    "Disconnects a Mailbox from its Resend inbox: nobody reads it from the next request on, its roster is deleted, and the inbox may be connected again as a new Mailbox. Resend keeps the inbox and its mail. Records the reason and the acting admin. Requires an interactive admin session that is not impersonating, read live; 404 while MAILBOX_DOMAIN is unset or the admin's email is unverified.",
  request: {
    params: mailboxIdParamsSchema,
    body: {
      required: true,
      content: {
        "application/json": { schema: adminMailboxDisconnectBodySchema },
      },
    },
  },
  responses: {
    204: { description: "Disconnected" },
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
    409: jsonErrorResponse("Conflict"),
    422: jsonErrorResponse("Unprocessable Entity"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const operator = requireInteractiveAdminAuthContext(c.var.authContext);
    const { id } = c.req.valid("param");
    const { reason } = c.req.valid("json");
    await disconnectMailbox(
      { mailboxId: id, reason, operatorUserId: operator.userId },
      recheckOperator(operator),
    );
    return empty(c);
  });
}
