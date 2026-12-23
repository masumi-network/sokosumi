import { createRoute } from "@hono/zod-openapi";

import { getEnv } from "@/config/env";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireInteractiveAdminAuthContext } from "@/middleware/auth";
import {
  adminMailboxCloseBodySchema,
  adminMailboxClosedSchema,
  mailboxIdParamsSchema,
} from "@/schemas/mailbox.schema";
import { closeMailbox } from "@/services/mailbox-close.service";
import { recheckOperator, refusalAs422 } from "../../context";

const route = createRoute({
  method: "post",
  path: "/{id}/close",
  operationId: "closeAdminMailbox",
  tags: ["Admin"],
  description:
    "Closes a Mailbox for good: nobody reads it from the next request on, then its Resend inbox and Sokosumi's copies of its mail are deleted. Its address stays taken. Resend keeps received mail for a period it does not document. `closed` is false when the deletion did not finish; the Mailbox stays unreadable and closing it again is safe. Records the reason and the acting admin. Requires an interactive admin session that is not impersonating, read live; 404 while MAILBOX_DOMAIN is unset or the admin's email is unverified. Waits on Resend.",
  request: {
    params: mailboxIdParamsSchema,
    body: {
      required: true,
      content: {
        "application/json": { schema: adminMailboxCloseBodySchema },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(adminMailboxClosedSchema, "Closed, or closing"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
    409: jsonErrorResponse("Conflict"),
    422: jsonErrorResponse("Unprocessable Entity - invalid or refused"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const operator = requireInteractiveAdminAuthContext(c.var.authContext);
    const { id } = c.req.valid("param");
    const { reason } = c.req.valid("json");
    const result = await refusalAs422(() =>
      closeMailbox(
        { mailboxId: id, reason, operatorUserId: operator.userId },
        getEnv(),
        recheckOperator(operator),
      ),
    );
    return ok(c, adminMailboxClosedSchema.parse(result));
  });
}
