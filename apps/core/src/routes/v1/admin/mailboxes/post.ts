import { createRoute } from "@hono/zod-openapi";

import { getEnv } from "@/config/env";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { created } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  adminMailboxConnectBodySchema,
  adminMailboxConnectedSchema,
} from "@/schemas/mailbox.schema";
import {
  MailboxRegistrationRefused,
  registerMailbox,
} from "@/services/mailbox-register.service";
import {
  planForOperator,
  refusalAs422,
  requireMailboxOperator,
} from "./context";

const route = createRoute({
  method: "post",
  path: "/",
  operationId: "connectAdminMailbox",
  tags: ["Admin"],
  description:
    "Connects a Resend inbox to an Organization workspace as a Mailbox with its first member, after the same checks as `/check`. Refuses with 422 when the address or the presence of earlier mail differs from `confirmed`. Records the reasons and the acting admin. Requires an interactive admin session that is not impersonating; 404 while the Mailbox gate is closed. Waits on Resend.",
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
    422: jsonErrorResponse("Unprocessable Entity - invalid or refused"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const operator = requireMailboxOperator(c);
    const { confirmed, ...body } = c.req.valid("json");
    const { mailboxId } = await refusalAs422(async () => {
      const plan = await planForOperator(body, operator.userId);
      if (
        plan.address !== confirmed.address ||
        plan.hasHistory !== confirmed.hasHistory
      )
        throw new MailboxRegistrationRefused(
          "The inbox changed since the check; check it again",
        );
      return registerMailbox(plan, getEnv());
    });
    return created(c, adminMailboxConnectedSchema.parse({ id: mailboxId }));
  });
}
