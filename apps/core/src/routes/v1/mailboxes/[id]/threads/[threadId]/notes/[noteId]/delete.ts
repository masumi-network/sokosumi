import { createRoute } from "@hono/zod-openapi";

import { jsonErrorResponse } from "@/helpers/openapi";
import { empty } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { mailboxThreadNoteParamsSchema } from "@/schemas/mailbox.schema";
import { deleteMailboxThreadNote } from "@/services/mailbox-note.service";
import { requireReadableMailbox } from "../../../../../context";

const route = createRoute({
  method: "delete",
  path: "/{id}/threads/{threadId}/notes/{noteId}",
  tags: ["Mailboxes"],
  description:
    "Delete your own internal note for good. Only its author may, while they may still reply from the Mailbox: 403 for readers, 404 for anyone else's note.",
  request: { params: mailboxThreadNoteParamsSchema },
  responses: {
    204: { description: "Deleted" },
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
    409: jsonErrorResponse("Conflict"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { id, threadId, noteId } = c.req.valid("param");
    const { caller, mailbox } = await requireReadableMailbox(c, id, "reply");
    await deleteMailboxThreadNote(
      caller,
      { mailboxId: mailbox.id, threadId },
      noteId,
    );
    return empty(c);
  });
}
