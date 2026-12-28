import { createRoute } from "@hono/zod-openapi";

import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { readMailboxFiles } from "@/lib/mailbox/attachments";
import {
  mailboxDraftParamsSchema,
  mailboxReplyConflictSchema,
  mailboxSavedDraftSchema,
  putMailboxDraftSchema,
} from "@/schemas/mailbox.schema";
import { saveMailboxDraft } from "@/services/mailbox-saved-draft.service";
import { requireDraftMailbox } from "../../../context";
import {
  messageContent,
  messageWithFiles,
  requireFilesTaken,
} from "../../../message-files";

const route = createRoute({
  method: "put",
  path: "/{id}/drafts/{draftId}",
  tags: ["Mailboxes"],
  description:
    "Save a reply or a new email as it is written, under an id the caller picks. It is kept as a draft in Resend; Core keeps only who writes it and since when. An email has one reply draft and a draft one writer: 409 with kind mailbox_saved_draft_changed and the draft when someone else writes it, or it has a newer revision. 404 with kind mailbox_saved_draft_gone once it was sent or discarded. Files as in a reply, only with replaceFiles. Only for people who reply from the Mailbox; readers get 403. 404 while MAILBOX_COMPOSE_ENABLED is off. 429 with Retry-After when saves have used their share of Resend's requests: try again with the text as it is then. After a 503 the save may have happened: the next one may get a 409 with the caller as editor, whose revision it takes.",
  middleware: messageWithFiles,
  request: {
    params: mailboxDraftParamsSchema,
    body: {
      required: true,
      content: messageContent("PutMailboxDraft", putMailboxDraftSchema),
    },
  },
  responses: {
    200: jsonSuccessResponse(mailboxSavedDraftSchema, "Draft saved"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
    409: {
      description: "Someone else writes the draft, or it has a newer revision",
      content: { "application/json": { schema: mailboxReplyConflictSchema } },
    },
    413: jsonErrorResponse("The files are too large"),
    422: jsonErrorResponse("Unprocessable Entity"),
    429: jsonErrorResponse("Too Many Requests"),
    503: jsonErrorResponse("Not confirmed; try again"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { id, draftId } = c.req.valid("param");
    const { replaceFiles = false, ...draft } = c.req.valid("json");
    const { caller, mailbox } = await requireDraftMailbox(c, id);
    requireFilesTaken(c.var.files, replaceFiles);
    const saved = await saveMailboxDraft({
      ...draft,
      caller,
      mailbox,
      draftId,
      files: await readMailboxFiles(c.var.files),
      replaceFiles,
    });
    return ok(c, mailboxSavedDraftSchema.parse(saved));
  });
}
