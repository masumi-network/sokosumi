import { createRoute } from "@hono/zod-openapi";

import { notFound } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  mailboxCursorQuerySchema,
  mailboxThreadParamsSchema,
  mailboxThreadSchema,
} from "@/schemas/mailbox.schema";
import { readMailboxThread } from "@/services/mailbox-read.service";
import { readMailboxThreadThrough } from "../../../context";

const route = createRoute({
  method: "get",
  path: "/{id}/threads/{threadId}",
  tags: ["Mailboxes"],
  description:
    "One page of a Mailbox thread's emails, oldest first, as plain text; pass nextCursor as cursor for the newer ones. A page holds at most 50 emails and about 1 MB, and an oversized email is cut and marked truncated. It is read through the Mailbox's own inbox: another inbox's thread, or a thread or cursor Resend does not know, is 404, and so is one holding only sent mail for those who may not list the sent folder. Each email carries its full From and Reply-To as Resend shows them; nothing says a sender is verified. Each email lists the attachments that can be downloaded and names the others. Reading marks nothing read: post unreadThrough to the read route once the thread is shown. Mark it done with doneThrough. The folder is where Resend has the thread now, or Core's record of it when Resend does not say in time. Internal notes come with the page whose emails they fall between. Only for people who read the Mailbox. The first page is cached up to ten minutes, at most 20 cached pages per Mailbox; a 404 is not cached. 429 with Retry-After when the Mailbox share of Resend is busy, 503 when Resend fails a read nothing cached can answer.",
  request: {
    params: mailboxThreadParamsSchema,
    query: mailboxCursorQuerySchema,
  },
  responses: {
    200: jsonSuccessResponse(mailboxThreadSchema, "Thread"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
    429: jsonErrorResponse("Too Many Requests"),
    503: jsonErrorResponse("Resend failed; try again shortly"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { id, threadId } = c.req.valid("param");
    const { cursor } = c.req.valid("query");
    const page = await readMailboxThreadThrough(
      c,
      id,
      threadId,
      (mailbox, userId) => readMailboxThread(mailbox, userId, threadId, cursor),
    );
    if (!page) throw notFound("Not Found");
    return ok(c, mailboxThreadSchema.parse(page));
  });
}
