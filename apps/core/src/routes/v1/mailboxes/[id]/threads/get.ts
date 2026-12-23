import { createRoute } from "@hono/zod-openapi";

import { getEnv } from "@/config/env";
import { notFound } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  mailboxIdParamsSchema,
  mailboxThreadPageSchema,
  mailboxThreadsQuerySchema,
} from "@/schemas/mailbox.schema";
import { listMailboxThreads } from "@/services/mailbox-read.service";
import { readThroughMailbox } from "../../context";

const route = createRoute({
  method: "get",
  path: "/{id}/threads",
  tags: ["Mailboxes"],
  description:
    "One page of a Mailbox's threads, newest first: those with received mail, or with folder sent those holding only mail it sent. No sender is ever marked verified; caution flags a thread with a recorded inbound email that failed its sender check, unread one with mail the caller has not read. Only for people who read the Mailbox; anything else is 404. The sent folder is only for those who may write new emails: 403 for readers, 404 while MAILBOX_COMPOSE_ENABLED is off. A cursor Resend no longer knows answers the first page, and inboxDeleted says the inbox itself was deleted in Resend. The first page is cached for a minute and refreshed in the background; 429 with Retry-After when the Mailbox share of Resend is busy, 503 when Resend fails a read nothing cached can answer.",
  request: { params: mailboxIdParamsSchema, query: mailboxThreadsQuerySchema },
  responses: {
    200: jsonSuccessResponse(mailboxThreadPageSchema, "Threads"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
    429: jsonErrorResponse("Too Many Requests"),
    503: jsonErrorResponse("Resend failed; try again shortly"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { id } = c.req.valid("param");
    const { cursor, folder } = c.req.valid("query");
    const sent = folder === "sent";
    if (sent && !getEnv().MAILBOX_COMPOSE_ENABLED) throw notFound("Not Found");
    const page = await readThroughMailbox(
      c,
      id,
      (mailbox, userId) => listMailboxThreads(mailbox, userId, cursor, folder),
      sent ? "reply" : "read",
    );
    return ok(c, mailboxThreadPageSchema.parse(page));
  });
}
