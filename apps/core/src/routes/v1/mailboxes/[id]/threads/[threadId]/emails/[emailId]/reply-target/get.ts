import { createRoute } from "@hono/zod-openapi";

import { notFound } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { savedReplyDrafts } from "@/lib/mailbox/saved-draft";
import {
  mailboxReplyTargetSchema,
  mailboxThreadEmailParamsSchema,
} from "@/schemas/mailbox.schema";
import { readMailboxReplyTarget } from "@/services/mailbox-reply.service";
import { readThroughMailbox } from "../../../../../../context";

const route = createRoute({
  method: "get",
  path: "/{id}/threads/{threadId}/emails/{emailId}/reply-target",
  tags: ["Mailboxes"],
  description:
    "Who a reply to this email reaches, read from its raw headers: the one Reply-To address, else the one From address. No recipients for an email we sent, automatic or bulk mail, several or unreadable addresses, or an address on the Mailbox's own domain. Beside it, everyone else on the email for a reply to all. Only for people who reply from the Mailbox; readers get 403. Apart from the thread because it takes three Resend calls per email.",
  request: { params: mailboxThreadEmailParamsSchema },
  responses: {
    200: jsonSuccessResponse(mailboxReplyTargetSchema, "Reply target"),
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
    const [target, [draft = null]] = await readThroughMailbox(
      c,
      id,
      (mailbox) =>
        Promise.all([
          readMailboxReplyTarget(mailbox, threadId, emailId),
          savedReplyDrafts(mailbox.id, { repliedEmailId: emailId }),
        ]),
      "reply",
    );
    if (!target) throw notFound("Not Found");
    return ok(
      c,
      mailboxReplyTargetSchema.parse({
        recipients: target.recipient ? [target.recipient] : [],
        replyAll: target.replyAll,
        leftOff: target.leftOff,
        from: target.from,
        draft,
      }),
    );
  });
}
