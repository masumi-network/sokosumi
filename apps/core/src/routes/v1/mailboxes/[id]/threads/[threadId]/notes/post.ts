import { createRoute } from "@hono/zod-openapi";

import { afterResponse } from "@/helpers/after-response";
import { notFound } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { created } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  mailboxThreadNoteSchema,
  mailboxThreadParamsSchema,
  postMailboxThreadNoteSchema,
} from "@/schemas/mailbox.schema";
import { saveMailboxThreadNote } from "@/services/mailbox-note.service";
import { notifyMailboxNote } from "@/services/mailbox-notification.service";
import { mailboxHasThread } from "@/services/mailbox-read.service";
import { requireReadableMailbox } from "../../../../context";

const route = createRoute({
  method: "post",
  path: "/{id}/threads/{threadId}/notes",
  tags: ["Mailboxes"],
  description:
    "Save an internal note on a thread, for everyone who reads the Mailbox. It stays in Sokosumi and is never sent to anyone, and it changes nothing else: not who has the thread, done or unread. A repeated id returns the note already saved; one used elsewhere or by someone else is 404. A thread holds at most 100 notes (422). Only for people who may reply: 403 for readers, 404 for anyone else and for a thread the Mailbox does not have. A thread without a record is looked up in Resend: 429 with Retry-After when the Mailbox share of Resend is busy, 503 when it fails.",
  request: {
    params: mailboxThreadParamsSchema,
    body: {
      required: true,
      content: { "application/json": { schema: postMailboxThreadNoteSchema } },
    },
  },
  responses: {
    201: jsonSuccessResponse(mailboxThreadNoteSchema, "Saved"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
    409: jsonErrorResponse("Conflict"),
    422: jsonErrorResponse("Unprocessable Entity"),
    429: jsonErrorResponse("Too Many Requests"),
    503: jsonErrorResponse("Resend failed; try again shortly"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { id, threadId } = c.req.valid("param");
    const { caller, mailbox } = await requireReadableMailbox(c, id, "reply");
    if (!(await mailboxHasThread(mailbox, threadId)))
      throw notFound("Not Found");
    const thread = { mailboxId: mailbox.id, threadId };
    const { note, isNew } = await saveMailboxThreadNote(
      caller,
      thread,
      c.req.valid("json"),
    );
    if (isNew) afterResponse(() => notifyMailboxNote(caller, thread, note));
    return created(c, mailboxThreadNoteSchema.parse(note));
  });
}
