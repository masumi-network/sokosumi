import { createRoute } from "@hono/zod-openapi";

import { getEnv } from "@/config/env";
import { notFound } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  mailboxDraftContentSchema,
  mailboxDraftParamsSchema,
} from "@/schemas/mailbox.schema";
import { openMailboxDraft } from "@/services/mailbox-saved-draft.service";
import { readThroughMailbox } from "../../../context";

const route = createRoute({
  method: "get",
  path: "/{id}/drafts/{draftId}",
  tags: ["Mailboxes"],
  description:
    "A saved draft with its content, read from Resend each time. Everyone who reads the Mailbox opens a reply draft; a new email's is 404 for those who may not reply. 404 with kind mailbox_saved_draft_gone once it was sent or discarded. 404 while MAILBOX_COMPOSE_ENABLED is off.",
  request: { params: mailboxDraftParamsSchema },
  responses: {
    200: jsonSuccessResponse(mailboxDraftContentSchema, "Draft"),
    401: jsonErrorResponse("Unauthorized"),
    404: jsonErrorResponse("Not Found"),
    429: jsonErrorResponse("Too Many Requests"),
    503: jsonErrorResponse("Resend failed; try again shortly"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { id, draftId } = c.req.valid("param");
    const draft = await readThroughMailbox(c, id, async (mailbox) => {
      if (!getEnv().MAILBOX_COMPOSE_ENABLED) return null;
      return openMailboxDraft(mailbox, draftId);
    });
    if (!draft) throw notFound("Not Found");
    return ok(c, mailboxDraftContentSchema.parse(draft));
  });
}
