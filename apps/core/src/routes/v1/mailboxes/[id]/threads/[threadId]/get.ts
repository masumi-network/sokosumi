import { createRoute } from "@hono/zod-openapi";

import { notFound } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  mailboxThreadParamsSchema,
  mailboxThreadSchema,
} from "@/schemas/mailbox.schema";
import { readMailboxThread } from "@/services/mailbox-read.service";
import { requireReadableMailbox } from "../../../context";

const route = createRoute({
  method: "get",
  path: "/{id}/threads/{threadId}",
  tags: ["Mailboxes"],
  description:
    "A Mailbox thread's emails, oldest first, as plain text, read through the Mailbox's own inbox: another inbox's thread, or one Resend does not know, is 404. Each inbound email carries Core's sender check, its full From and its Reply-To. Roster members only. Cached up to ten minutes, at most 20 cached pages per Mailbox; a 404 is not cached. 429 with Retry-After when the Mailbox share of Resend is busy, 503 when Resend fails a read nothing cached can answer.",
  request: { params: mailboxThreadParamsSchema },
  responses: {
    200: jsonSuccessResponse(mailboxThreadSchema, "Thread"),
    401: jsonErrorResponse("Unauthorized"),
    404: jsonErrorResponse("Not Found"),
    429: jsonErrorResponse("Too Many Requests"),
    503: jsonErrorResponse("Resend failed; try again shortly"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { id, threadId } = c.req.valid("param");
    const { mailbox } = await requireReadableMailbox(c, id);
    const emails = await readMailboxThread(mailbox, threadId);
    if (!emails) throw notFound("Not Found");
    return ok(c, mailboxThreadSchema.parse({ emails }));
  });
}
