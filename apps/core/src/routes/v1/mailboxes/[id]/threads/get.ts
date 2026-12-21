import { createRoute } from "@hono/zod-openapi";

import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  mailboxIdParamsSchema,
  mailboxThreadPageSchema,
  mailboxThreadsQuerySchema,
} from "@/schemas/mailbox.schema";
import { listMailboxThreads } from "@/services/mailbox-read.service";
import { requireReadableMailbox } from "../../context";

const route = createRoute({
  method: "get",
  path: "/{id}/threads",
  tags: ["Mailboxes"],
  description:
    "One page of a Mailbox's threads, newest first. A thread's sender check is the worst check of its inbound emails, given only when Core recorded every email the page counts and none after the page was read; otherwise unchecked. Roster members only; anything else is 404. The first page is cached for a minute and refreshed in the background; 429 with Retry-After when the Mailbox share of Resend is busy, 503 when Resend fails a read nothing cached can answer.",
  request: { params: mailboxIdParamsSchema, query: mailboxThreadsQuerySchema },
  responses: {
    200: jsonSuccessResponse(mailboxThreadPageSchema, "Threads"),
    401: jsonErrorResponse("Unauthorized"),
    404: jsonErrorResponse("Not Found"),
    429: jsonErrorResponse("Too Many Requests"),
    503: jsonErrorResponse("Resend failed; try again shortly"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { id } = c.req.valid("param");
    const { cursor } = c.req.valid("query");
    const { mailbox } = await requireReadableMailbox(c, id);
    return ok(
      c,
      mailboxThreadPageSchema.parse(await listMailboxThreads(mailbox, cursor)),
    );
  });
}
