import { createRoute } from "@hono/zod-openapi";

import { getEnv } from "@/config/env";
import { notFound, unprocessableEntity } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  mailboxIdParamsSchema,
  mailboxThreadPageSchema,
  mailboxThreadsQuerySchema,
} from "@/schemas/mailbox.schema";
import {
  listMailboxThreads,
  searchMailboxThreads,
} from "@/services/mailbox-read.service";
import { readThroughMailbox, requireReadableMailbox } from "../../context";

const route = createRoute({
  method: "get",
  path: "/{id}/threads",
  tags: ["Mailboxes"],
  description:
    "One page of a Mailbox's threads, newest first: those of the inbox, which holds only received mail, or with folder those Resend keeps in archive, spam or trash, or with sent those holding only mail it sent and not moved elsewhere. No sender is ever marked verified; caution flags a thread with a recorded inbound email that failed its sender check, unread one with mail the caller has not read, assignee who has it and done whether it is; those two are the same for everyone. With view, only the matching threads: open ones of the inbox, or mine and done ones of inbox and archive; at most 20 from up to 300 read, so a page may be short or empty and still have a nextCursor. With q, a search of the whole Mailbox but spam and trash, mail it sent included, internal notes not; threads holding only sent mail come only to those who may list the sent folder, in every folder and in a search; others get a thread of archive, spam or trash only when Core recorded mail received in it, so such a page may be short or empty too. A search page may be short or empty and still have a nextCursor. A search is never cached: it waits for Resend and up to two seconds for its share. Only for people who read the Mailbox; anything else is 404. The sent folder is only for those who may write new emails: 403 for readers, 404 while MAILBOX_COMPOSE_ENABLED is off. inboxDeleted says the inbox itself was deleted in Resend. The first page is cached for a minute and refreshed in the background; 429 with Retry-After when the Mailbox share of Resend is busy, 503 when Resend fails a read nothing cached can answer.",
  request: { params: mailboxIdParamsSchema, query: mailboxThreadsQuerySchema },
  responses: {
    200: jsonSuccessResponse(mailboxThreadPageSchema, "Threads"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
    429: jsonErrorResponse("Too Many Requests"),
    422: jsonErrorResponse("Unprocessable Entity"),
    503: jsonErrorResponse("Resend failed; try again shortly"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { id } = c.req.valid("param");
    const { cursor, folder, view, q } = c.req.valid("query");
    const sent = folder === "sent";
    if (sent && !getEnv().MAILBOX_COMPOSE_ENABLED) throw notFound("Not Found");
    if (folder !== "inbox" && view)
      throw unprocessableEntity("Only the inbox folder has a view");
    if (q && (folder !== "inbox" || view))
      throw unprocessableEntity("A search covers the whole Mailbox");
    // Only a search and these folders mix threads with sent mail only with others.
    let withSentOnly = false;
    if (q || (folder !== "inbox" && !sent)) {
      const { mailbox } = await requireReadableMailbox(c, id);
      withSentOnly =
        mailbox.access === "reply" && Boolean(getEnv().MAILBOX_COMPOSE_ENABLED);
    }
    if (q) {
      const found = await readThroughMailbox(
        c,
        id,
        (inbox, userId, recheck) =>
          searchMailboxThreads(inbox, userId, q, cursor, withSentOnly, recheck),
        // Sent-only threads need the same access again after the wait.
        withSentOnly ? "reply" : "read",
      );
      return ok(c, mailboxThreadPageSchema.parse(found));
    }
    const page = await readThroughMailbox(
      c,
      id,
      (mailbox, userId) =>
        listMailboxThreads(mailbox, userId, cursor, {
          folder,
          view,
          withSentOnly,
        }),
      sent || withSentOnly ? "reply" : "read",
    );
    return ok(c, mailboxThreadPageSchema.parse(page));
  });
}
