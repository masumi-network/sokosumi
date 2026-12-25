import { createRoute } from "@hono/zod-openapi";

import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  mailboxDraftContentSchema,
  mailboxDraftParamsSchema,
} from "@/schemas/mailbox.schema";
import { takeOverMailboxDraft } from "@/services/mailbox-saved-draft.service";
import { requireDraftMailbox } from "../../../../context";

const route = createRoute({
  method: "post",
  path: "/{id}/drafts/{draftId}/take-over",
  tags: ["Mailboxes"],
  description:
    "Become the draft's writer and get its content with a new revision. Whoever wrote it before gets 409 on their next save, and may take it back. 409 for a reply whose first save was never confirmed: its writer saves it again, or anyone discards it. 422 when it is too long or has files that cannot be sent, which only a draft written in Resend can. 404 with kind mailbox_saved_draft_gone once it was sent or discarded. Only for people who reply from the Mailbox; readers get 403. 404 while MAILBOX_COMPOSE_ENABLED is off. 429 with Retry-After while it is being saved or sent.",
  request: { params: mailboxDraftParamsSchema },
  responses: {
    200: jsonSuccessResponse(mailboxDraftContentSchema, "Draft taken over"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
    409: jsonErrorResponse("Conflict"),
    413: jsonErrorResponse("The files are too large"),
    422: jsonErrorResponse("Unprocessable Entity"),
    429: jsonErrorResponse("Too Many Requests"),
    503: jsonErrorResponse("Not confirmed; try again"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { id, draftId } = c.req.valid("param");
    const { caller, mailbox } = await requireDraftMailbox(c, id);
    const draft = await takeOverMailboxDraft({ caller, mailbox, draftId });
    return ok(c, mailboxDraftContentSchema.parse(draft));
  });
}
