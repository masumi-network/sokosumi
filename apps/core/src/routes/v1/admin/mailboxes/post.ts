import { createRoute } from "@hono/zod-openapi";

import { getEnv } from "@/config/env";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { created } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireInteractiveAdminAuthContext } from "@/middleware/auth";
import {
  adminMailboxConnectBodySchema,
  adminMailboxConnectedSchema,
} from "@/schemas/mailbox.schema";
import { registerMailbox } from "@/services/mailbox-register.service";
import {
  planForOperator,
  recheckOperator,
  refusalAs422,
  requireConfirmed,
} from "./context";

const route = createRoute({
  method: "post",
  path: "/",
  operationId: "connectAdminMailbox",
  tags: ["Admin"],
  description:
    "Connects a Resend inbox to an Organization workspace as a Mailbox with its first member, after the same checks as `/check`. Refuses with 422 when anything differs from the check that issued `confirmation`. Records the reasons and the acting admin. Requires an interactive admin session that is not impersonating, read live; 404 while MAILBOX_DOMAIN is unset or the admin's email is unverified. Waits on Resend.",
  request: {
    body: {
      required: true,
      content: {
        "application/json": { schema: adminMailboxConnectBodySchema },
      },
    },
  },
  responses: {
    201: jsonSuccessResponse(adminMailboxConnectedSchema, "The new Mailbox"),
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
    const { confirmation, ...body } = c.req.valid("json");
    const { mailboxId } = await refusalAs422(async () => {
      const plan = await planForOperator(body, operator.userId);
      requireConfirmed(plan, confirmation);
      return registerMailbox(plan, getEnv(), async (tx) => {
        await recheckOperator(operator)(tx);
        // Resend and the locks may have outlasted the confirmation.
        requireConfirmed(plan, confirmation);
      });
    });
    return created(c, adminMailboxConnectedSchema.parse({ id: mailboxId }));
  });
}
