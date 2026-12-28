import { createRoute } from "@hono/zod-openapi";

import { jsonErrorResponse } from "@/helpers/openapi";
import { empty } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  mailboxThreadParamsSchema,
  postMailboxThreadReadSchema,
} from "@/schemas/mailbox.schema";
import { clearMailboxNotifications } from "@/services/mailbox-notification.service";
import { markMailboxThreadRead } from "@/services/mailbox-unread.service";
import { requireReadableMailbox } from "../../../../context";

const route = createRoute({
  method: "post",
  path: "/{id}/threads/{threadId}/read",
  tags: ["Mailboxes"],
  description:
    "Mark a Mailbox thread read for the caller only, up to the unreadThrough they were shown; later mail makes it unread again. Also reads the caller's alerts about the thread. Idempotent and never moves back; a thread without recorded mail changes nothing. Only for people who read the Mailbox; anything else is 404. Database-only.",
  request: {
    params: mailboxThreadParamsSchema,
    body: {
      required: true,
      content: { "application/json": { schema: postMailboxThreadReadSchema } },
    },
  },
  responses: {
    204: { description: "Read" },
    401: jsonErrorResponse("Unauthorized"),
    404: jsonErrorResponse("Not Found"),
    422: jsonErrorResponse("Unprocessable Entity"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { id, threadId } = c.req.valid("param");
    const { through } = c.req.valid("json");
    const { caller, mailbox } = await requireReadableMailbox(c, id);
    await markMailboxThreadRead(caller.userId, mailbox.id, threadId, through);
    // Awaited, so the unread count Web asks for next is without them.
    await clearMailboxNotifications(
      { mailboxId: mailbox.id, threadId },
      caller.userId,
    );
    return empty(c);
  });
}
