import { createRoute } from "@hono/zod-openapi";

import { getEnv } from "@/config/env";
import { notFound } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { created } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { readMailboxFiles } from "@/lib/mailbox/attachments";
import {
  mailboxIdParamsSchema,
  mailboxReplyConflictSchema,
  mailboxReplySentSchema,
  postMailboxEmailSchema,
} from "@/schemas/mailbox.schema";
import { sendNewMailboxEmail } from "@/services/mailbox-compose.service";
import { requireReadableMailbox } from "../../context";
import {
  messageContent,
  messageWithFiles,
  requireFilesTaken,
} from "../../message-files";

const route = createRoute({
  method: "post",
  path: "/{id}/emails",
  tags: ["Mailboxes"],
  description:
    "Write a new plain-text email to up to 10 people, from the Mailbox's address. Repeating a draftId sends once; with another text, subject, recipients or files it is 409. While an earlier new email of the caller is unconfirmed, another one is 409 with its unresolvedReplyId; send that back to go on. 422 with kind mailbox_recipient_invalid and the recipients it is about when an address or its domain takes no email, or is Cuso's. 409 with kind mailbox_compose_paused while spam reports or failed addresses pause new emails. With savedDraft, Core writes this content into that draft and sends it; 404 with kind mailbox_saved_draft_gone when it was sent or discarded, 409 with kind mailbox_saved_draft_changed and the draft when someone else writes it now or it has a newer revision. When there are files, send multipart/form-data: the same JSON in `message`, and up to 5 `files` of 4 MB together. 413 when they are larger; 422 with kind mailbox_files_refused when a file is empty or of a type that cannot be sent, or when Resend refuses the email with them, and nothing is sent then. Nobody scans them. Only for people who reply from the Mailbox; readers get 403. 404 while MAILBOX_COMPOSE_ENABLED is off. 429 with Retry-After while another email of the caller is being sent, over the hourly and daily caps, which count each recipient, or when Resend is busy. After a 503 the email may be out: repeat the same request.",
  middleware: messageWithFiles,
  request: {
    params: mailboxIdParamsSchema,
    body: {
      required: true,
      content: messageContent("PostMailboxEmail", postMailboxEmailSchema),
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
    413: jsonErrorResponse("The files are too large"),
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
    const { savedDraft } = email;
    if (savedDraft) requireFilesTaken(c.var.files, savedDraft.replaceFiles);
    const sent = await sendNewMailboxEmail({
      ...email,
      files: await readMailboxFiles(c.var.files),
      caller,
      mailbox,
      auth: c.var.authContext,
      workspace: c.var.workspaceContext,
    });
    return created(c, mailboxReplySentSchema.parse(sent));
  });
}
