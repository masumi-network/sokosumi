import { createRoute } from "@hono/zod-openapi";

import { getEnv } from "@/config/env";
import { notFound } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { created } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  mailboxReplyConflictSchema,
  mailboxReplySentSchema,
  mailboxThreadEmailParamsSchema,
  postMailboxForwardSchema,
} from "@/schemas/mailbox.schema";
import { sendMailboxForward } from "@/services/mailbox-forward.service";
import { requireReadableMailbox } from "../../../../../../context";

const route = createRoute({
  method: "post",
  path: "/{id}/threads/{threadId}/emails/{emailId}/forward",
  tags: ["Mailboxes"],
  description:
    "Forward a received email to up to 10 people, from the Mailbox's address, with an optional note. The original is quoted and all its files are sent, unscanned. An email that takes no reply can be forwarded too. Repeating a draftId sends once; with another note or recipients it is 409. While an earlier reply or forward of the caller in the thread is unconfirmed, another one is 409 with its unresolvedReplyId; send that back to go on. 422 with kind mailbox_forward_refused when a file is not of a type the Mailbox offers (forwardFiles names each), or when Resend refuses the email, for example as too large; nothing is sent then. 422 with kind mailbox_recipient_invalid and the recipients it is about when an address or its domain takes no email, or is Cuso's or the Mailbox's own. 409 with kind mailbox_compose_paused while spam reports or failed addresses pause new emails. Only for people who reply from the Mailbox; readers get 403. 404 while MAILBOX_COMPOSE_ENABLED is off, and for an email the Mailbox sent. 429 with Retry-After while another email of the caller is being sent, over the hourly and daily caps of new emails, which count each recipient, or when Resend is busy. After a 503 the forward may be out: repeat the same request.",
  request: {
    params: mailboxThreadEmailParamsSchema,
    body: {
      required: true,
      content: { "application/json": { schema: postMailboxForwardSchema } },
    },
  },
  responses: {
    201: jsonSuccessResponse(mailboxReplySentSchema, "Email forwarded"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
    409: {
      description:
        "The draft changed, an earlier email is unconfirmed, or new emails are paused",
      content: { "application/json": { schema: mailboxReplyConflictSchema } },
    },
    422: jsonErrorResponse("Unprocessable Entity"),
    429: jsonErrorResponse("Too Many Requests"),
    503: jsonErrorResponse("Not confirmed; repeat the same request"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { id, threadId, emailId } = c.req.valid("param");
    const forward = c.req.valid("json");
    const { caller, mailbox } = await requireReadableMailbox(c, id, "reply");
    if (!getEnv().MAILBOX_COMPOSE_ENABLED) throw notFound("Not Found");
    const sent = await sendMailboxForward({
      ...forward,
      threadId,
      emailId,
      caller,
      mailbox,
      auth: c.var.authContext,
      workspace: c.var.workspaceContext,
    });
    return created(c, mailboxReplySentSchema.parse(sent));
  });
}
