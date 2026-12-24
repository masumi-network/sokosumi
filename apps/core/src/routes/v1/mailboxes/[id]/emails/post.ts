import { createRoute } from "@hono/zod-openapi";

import { getEnv } from "@/config/env";
import { notFound } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { created } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  mailboxIdParamsSchema,
  mailboxReplyConflictSchema,
  mailboxReplySentSchema,
  postMailboxEmailSchema,
} from "@/schemas/mailbox.schema";
import { sendNewMailboxEmail } from "@/services/mailbox-compose.service";
import { requireReadableMailbox } from "../../context";

const route = createRoute({
  method: "post",
  path: "/{id}/emails",
  tags: ["Mailboxes"],
  description:
    "Write a new plain-text email to up to 10 people, from the Mailbox's address. Repeating a draftId sends once; with another text, subject or recipients it is 409. While an earlier new email of the caller is unconfirmed, another one is 409 with its unresolvedReplyId; send that back to go on. 422 with kind mailbox_recipient_invalid and the recipients it is about when an address or its domain takes no email, or is Cuso's. 409 with kind mailbox_compose_paused while spam reports or failed addresses pause new emails. Only for people who reply from the Mailbox; readers get 403. 404 while MAILBOX_COMPOSE_ENABLED is off. 429 with Retry-After while another email of the caller is being sent, over the hourly and daily caps, which count each recipient, or when Resend is busy. After a 503 the email may be out: repeat the same request.",
  request: {
    params: mailboxIdParamsSchema,
    body: {
      required: true,
      content: { "application/json": { schema: postMailboxEmailSchema } },
    },
  },
  responses: {
    201: jsonSuccessResponse(mailboxReplySentSchema, "Email sent"),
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
    const { id } = c.req.valid("param");
    const email = c.req.valid("json");
    const { caller, mailbox } = await requireReadableMailbox(c, id, "reply");
    if (!getEnv().MAILBOX_COMPOSE_ENABLED) throw notFound("Not Found");
    const sent = await sendNewMailboxEmail({
      ...email,
      caller,
      mailbox,
      auth: c.var.authContext,
      workspace: c.var.workspaceContext,
    });
    return created(c, mailboxReplySentSchema.parse(sent));
  });
}
