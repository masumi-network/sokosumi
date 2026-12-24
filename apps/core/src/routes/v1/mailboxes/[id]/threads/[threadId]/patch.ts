import { createRoute } from "@hono/zod-openapi";

import { notFound } from "@/helpers/error";
import { jsonErrorResponse } from "@/helpers/openapi";
import { empty } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  mailboxAssigneeConflictSchema,
  mailboxThreadParamsSchema,
  patchMailboxThreadSchema,
} from "@/schemas/mailbox.schema";
import { mailboxHasThread } from "@/services/mailbox-read.service";
import {
  assignMailboxThread,
  setMailboxThreadDone,
} from "@/services/mailbox-thread.service";
import { requireReadableMailbox } from "../../../context";

const route = createRoute({
  method: "patch",
  path: "/{id}/threads/{threadId}",
  tags: ["Mailboxes"],
  description:
    "Assign a thread, or mark it done or open again, for everyone who reads the Mailbox. Assigning names the assignee the caller was shown: 409 with the current one when someone else changed it. Only people who may reply can be assigned (422), and assigning gives nobody access. Done holds until newer mail is received and takes the thread out of everyone's unread count; the last click wins. Only for people who may reply: 403 for readers, 404 for anyone else and for a thread the Mailbox does not have. A thread without recorded mail is looked up in Resend: 429 with Retry-After when the Mailbox share of Resend is busy, 503 when it fails.",
  request: {
    params: mailboxThreadParamsSchema,
    body: {
      required: true,
      content: { "application/json": { schema: patchMailboxThreadSchema } },
    },
  },
  responses: {
    204: { description: "Saved" },
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
    409: {
      description: "Conflict",
      content: {
        "application/json": { schema: mailboxAssigneeConflictSchema },
      },
    },
    422: jsonErrorResponse("Unprocessable Entity"),
    429: jsonErrorResponse("Too Many Requests"),
    503: jsonErrorResponse("Resend failed; try again shortly"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { id, threadId } = c.req.valid("param");
    const change = c.req.valid("json");
    const { caller, mailbox } = await requireReadableMailbox(c, id, "reply");
    if (!(await mailboxHasThread(mailbox, threadId)))
      throw notFound("Not Found");
    const thread = { mailboxId: mailbox.id, threadId };
    if ("doneThrough" in change)
      await setMailboxThreadDone(caller, thread, change.doneThrough);
    else await assignMailboxThread(caller, thread, change);
    return empty(c);
  });
}
