import { createRoute } from "@hono/zod-openapi";

import { notFound } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  mailboxEmailHtmlSchema,
  mailboxThreadEmailParamsSchema,
} from "@/schemas/mailbox.schema";
import { readMailboxEmailHtml } from "@/services/mailbox-read.service";
import { readMailboxThreadThrough } from "../../../../../../context";

const route = createRoute({
  method: "get",
  path: "/{id}/threads/{threadId}/emails/{emailId}/html",
  tags: ["Mailboxes"],
  description:
    "The HTML of one email exactly as the sender wrote it, cut at 500,000 characters. It is untrusted: clean it and render it only in a sandboxed frame. Read through the Mailbox's own inbox, so an email of another inbox or thread, or of a thread the caller cannot open, is 404. Only for people who read the Mailbox. Apart from the thread because few readers open it and it can be large.",
  request: { params: mailboxThreadEmailParamsSchema },
  responses: {
    200: jsonSuccessResponse(mailboxEmailHtmlSchema, "Email HTML"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
    429: jsonErrorResponse("Too Many Requests"),
    503: jsonErrorResponse("Resend failed; try again shortly"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { id, threadId, emailId } = c.req.valid("param");
    const html = await readMailboxThreadThrough(c, id, threadId, (mailbox) =>
      readMailboxEmailHtml(mailbox, threadId, emailId),
    );
    if (!html) throw notFound("Not Found");
    return ok(c, mailboxEmailHtmlSchema.parse(html));
  });
}
