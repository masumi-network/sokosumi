import { createRoute } from "@hono/zod-openapi";

import { getEnv } from "@/config/env";
import { notFound } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { created } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { readMailboxFiles } from "@/lib/mailbox/attachments";
import {
  mailboxReplyConflictSchema,
  mailboxReplySentSchema,
  mailboxThreadParamsSchema,
  postMailboxReplySchema,
} from "@/schemas/mailbox.schema";
import { sendMailboxReply } from "@/services/mailbox-reply.service";
import { requireReadableMailbox } from "../../../../context";
import {
  messageContent,
  messageWithFiles,
  requireFilesTaken,
} from "../../../../message-files";

const route = createRoute({
  method: "post",
  path: "/{id}/threads/{threadId}/reply",
  tags: ["Mailboxes"],
  description:
    "Answer one received email in plain text, from the Mailbox's address and in its thread. It goes to the recipient the reply target names, 409 with the new ones when expectedRecipients differs, 422 with kind mailbox_email_takes_no_reply when the email takes no reply. cc and bcc reach more people, up to 10 in all; 422 with kind mailbox_recipient_invalid names those that take no email. People who are not on that email count against the caps of new emails, and are 409 with kind mailbox_compose_paused while those are paused. cc, bcc and savedDraft are 404 while MAILBOX_COMPOSE_ENABLED is off. Repeating a draftId sends once; with another text, other recipients or other files it is 409. While an earlier reply of the caller in the thread is unconfirmed, a new one is 409 with its unresolvedReplyId; send that back to go on. When someone else answered the thread since that email, in Resend or in the app, or is answering it, and shownIds does not name it, 409 with kind mailbox_thread_answered and an answersKey; send that back to go on. An email sent in Resend names nobody, so it can be the earlier attempt of a repeated draft. With savedDraft, Core writes this content into that draft and sends it; 404 with kind mailbox_saved_draft_gone when it was sent or discarded, 409 with kind mailbox_saved_draft_changed and the draft when someone else writes it now or it has a newer revision. Without savedDraft, that 409 also comes when the email has someone else's draft. When there are files, send multipart/form-data: the same JSON in `message`, and up to 5 `files` of 4 MB together. 413 when they are larger; 422 with kind mailbox_files_refused when a file is empty or of a type that cannot be sent, or when Resend refuses the email with them, and nothing is sent then. Nobody scans them. Only for people who reply from the Mailbox; readers get 403. 429 with Retry-After while another reply of the caller is being sent, over the hourly caps, or when Resend is busy. After a 503 the reply may be out: repeat the same request.",
  middleware: messageWithFiles,
  request: {
    params: mailboxThreadParamsSchema,
    body: {
      required: true,
      content: messageContent("PostMailboxReply", postMailboxReplySchema),
    },
  },
  responses: {
    201: jsonSuccessResponse(mailboxReplySentSchema, "Reply sent"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
    409: {
      description:
        "The recipients or the draft changed, or an answer may already be out",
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
    const { id, threadId } = c.req.valid("param");
    const body = c.req.valid("json");
    const { caller, mailbox } = await requireReadableMailbox(c, id, "reply");
    const { cc, bcc, savedDraft } = body;
    if (
      !getEnv().MAILBOX_COMPOSE_ENABLED &&
      (cc?.length || bcc?.length || savedDraft)
    )
      throw notFound("Not Found");
    if (savedDraft) requireFilesTaken(c.var.files, savedDraft.replaceFiles);
    const sent = await sendMailboxReply({
      caller,
      mailbox,
      auth: c.var.authContext,
      workspace: c.var.workspaceContext,
      threadId,
      emailId: body.inReplyToEmailId,
      expectedRecipients: body.expectedRecipients,
      cc,
      bcc,
      text: body.text,
      files: await readMailboxFiles(c.var.files),
      draftId: body.draftId,
      unresolvedReplyId: body.unresolvedReplyId,
      shownIds: body.shownIds,
      answersKey: body.answersKey,
      savedDraft,
    });
    return created(c, mailboxReplySentSchema.parse(sent));
  });
}
