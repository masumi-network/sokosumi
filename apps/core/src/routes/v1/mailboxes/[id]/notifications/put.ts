import { createRoute } from "@hono/zod-openapi";

import { jsonErrorResponse } from "@/helpers/openapi";
import { empty } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  mailboxIdParamsSchema,
  putMailboxNotificationsSchema,
} from "@/schemas/mailbox.schema";
import { setMailboxNewMailAlerts } from "@/services/mailbox-notification.service";
import { requireReadableMailbox } from "../../context";

const route = createRoute({
  method: "put",
  path: "/{id}/notifications",
  tags: ["Mailboxes"],
  description:
    "Switch the caller's own alerts about new mail in this Mailbox, off until switched on. They cover threads assigned to nobody; an assignee is alerted either way. Anyone who reads the Mailbox; anyone else gets 404.",
  request: {
    params: mailboxIdParamsSchema,
    body: {
      required: true,
      content: {
        "application/json": { schema: putMailboxNotificationsSchema },
      },
    },
  },
  responses: {
    204: { description: "Saved" },
    401: jsonErrorResponse("Unauthorized"),
    404: jsonErrorResponse("Not Found"),
    409: jsonErrorResponse("Conflict"),
    422: jsonErrorResponse("Unprocessable Entity"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { id } = c.req.valid("param");
    const { newMailAlerts } = c.req.valid("json");
    const { caller, mailbox } = await requireReadableMailbox(c, id);
    await setMailboxNewMailAlerts(caller.userId, mailbox.id, newMailAlerts);
    return empty(c);
  });
}
