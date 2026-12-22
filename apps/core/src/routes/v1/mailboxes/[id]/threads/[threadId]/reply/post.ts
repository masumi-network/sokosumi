import { createRoute } from "@hono/zod-openapi";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";

import { conflict, notFound, unprocessableEntity } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { created } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  mailboxReplyConflictSchema,
  mailboxReplySentSchema,
  mailboxThreadParamsSchema,
  postMailboxReplySchema,
} from "@/schemas/mailbox.schema";
import {
  readMailboxReplyTarget,
  sendMailboxReply,
} from "@/services/mailbox-reply.service";
import {
  readThroughMailbox,
  requireReadableMailbox,
} from "../../../../context";

const route = createRoute({
  method: "post",
  path: "/{id}/threads/{threadId}/reply",
  tags: ["Mailboxes"],
  description:
    "Answer one received email in plain text, from the Mailbox's address and in its thread. It goes only to the recipients the reply target names: 409 with the new ones when expectedRecipients differs, 422 when the email takes no reply. Repeating a draftId sends once; with another text or recipient it is 409. While an earlier reply of the caller in the thread is unconfirmed, a new one is 409 with its unresolvedReplyId; send that back to go on. Only for people who reply from the Mailbox; readers get 403. 429 with Retry-After while another reply of the caller is being sent, over the hourly caps, or when Resend is busy. After a 503 the reply may be out: repeat the same request.",
  request: {
    params: mailboxThreadParamsSchema,
    body: {
      required: true,
      content: { "application/json": { schema: postMailboxReplySchema } },
    },
  },
  responses: {
    201: jsonSuccessResponse(mailboxReplySentSchema, "Reply sent"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
    409: {
      description: "The recipients or the draft changed",
      content: { "application/json": { schema: mailboxReplyConflictSchema } },
    },
    422: jsonErrorResponse("Unprocessable Entity"),
    429: jsonErrorResponse("Too Many Requests"),
    503: jsonErrorResponse("Not confirmed; repeat the same request"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { id, threadId } = c.req.valid("param");
    const body = c.req.valid("json");
    const { caller, mailbox } = await requireReadableMailbox(c, id, "reply");
    const target = await readThroughMailbox(
      c,
      id,
      (now) => readMailboxReplyTarget(now, threadId, body.inReplyToEmailId),
      "reply",
    );
    if (!target) throw notFound("Not Found");
    const { recipient } = target;
    if (!recipient)
      throw unprocessableEntity("This email cannot be replied to from here");
    if (
      body.expectedRecipients.length !== 1 ||
      body.expectedRecipients[0] !== recipient
    )
      throw conflict("The reply would reach someone else than shown", {
        kind: CORE_API_ERROR_KINDS.MAILBOX_RECIPIENTS_CHANGED,
        extensions: { recipients: [recipient] },
      });
    const sent = await sendMailboxReply({
      caller,
      mailbox,
      auth: c.var.authContext,
      workspace: c.var.workspaceContext,
      threadId,
      emailId: body.inReplyToEmailId,
      recipient,
      text: body.text,
      draftId: body.draftId,
      unresolvedReplyId: body.unresolvedReplyId,
    });
    return created(c, mailboxReplySentSchema.parse(sent));
  });
}
