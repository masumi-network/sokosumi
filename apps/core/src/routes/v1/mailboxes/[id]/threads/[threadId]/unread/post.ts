import { createRoute } from "@hono/zod-openapi";

import { jsonErrorResponse } from "@/helpers/openapi";
import { empty } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { mailboxThreadParamsSchema } from "@/schemas/mailbox.schema";
import { markMailboxThreadUnread } from "@/services/mailbox-unread.service";
import { requireReadableMailbox } from "../../../../context";

const route = createRoute({
  method: "post",
  path: "/{id}/threads/{threadId}/unread",
  tags: ["Mailboxes"],
  description:
    "Mark a Mailbox thread unread for the caller only, by moving their read mark to just before its newest received email. Idempotent; changes nothing where the thread's canMarkUnread is false. Only for people who read the Mailbox; anything else is 404. Database-only.",
  request: { params: mailboxThreadParamsSchema },
  responses: {
    204: { description: "Unread" },
    401: jsonErrorResponse("Unauthorized"),
    404: jsonErrorResponse("Not Found"),
    422: jsonErrorResponse("Unprocessable Entity"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { id, threadId } = c.req.valid("param");
    const { caller, mailbox } = await requireReadableMailbox(c, id);
    await markMailboxThreadUnread(caller.userId, mailbox.id, threadId);
    return empty(c);
  });
}
