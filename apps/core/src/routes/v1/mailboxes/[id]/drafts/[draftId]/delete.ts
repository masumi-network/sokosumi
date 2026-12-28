import { createRoute } from "@hono/zod-openapi";

import { jsonErrorResponse } from "@/helpers/openapi";
import { empty } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  mailboxDraftParamsSchema,
  mailboxDraftRevisionQuerySchema,
  mailboxReplyConflictSchema,
} from "@/schemas/mailbox.schema";
import { discardMailboxDraft } from "@/services/mailbox-saved-draft.service";
import { requireDraftMailbox } from "../../../context";

const route = createRoute({
  method: "delete",
  path: "/{id}/drafts/{draftId}",
  tags: ["Mailboxes"],
  description:
    "Discard a saved draft for good, in Resend too. Everyone who replies from the Mailbox may, with the revision they last saw: 409 with kind mailbox_saved_draft_changed and the draft when it has another one. 404 with kind mailbox_saved_draft_gone once it was sent or discarded. Readers get 403. 404 while MAILBOX_COMPOSE_ENABLED is off. After a 503 it may be deleted: repeat the request.",
  request: {
    params: mailboxDraftParamsSchema,
    query: mailboxDraftRevisionQuerySchema,
  },
  responses: {
    204: { description: "Discarded" },
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
    409: {
      description: "Someone else writes the draft, or it has a newer revision",
      content: { "application/json": { schema: mailboxReplyConflictSchema } },
    },
    429: jsonErrorResponse("Too Many Requests"),
    503: jsonErrorResponse("Not confirmed; try again"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { id, draftId } = c.req.valid("param");
    const { revision } = c.req.valid("query");
    const { caller, mailbox } = await requireDraftMailbox(c, id);
    await discardMailboxDraft({ caller, mailbox, draftId, revision });
    return empty(c);
  });
}
