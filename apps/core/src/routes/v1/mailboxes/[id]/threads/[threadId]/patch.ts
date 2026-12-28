import { createRoute } from "@hono/zod-openapi";

import { afterResponse } from "@/helpers/after-response";
import { notFound, unprocessableEntity } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { empty, ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  mailboxAssigneeConflictSchema,
  mailboxThreadMovedSchema,
  mailboxThreadParamsSchema,
  patchMailboxThreadSchema,
} from "@/schemas/mailbox.schema";
import { moveMailboxThread } from "@/services/mailbox-folder.service";
import {
  clearMailboxNotifications,
  notifyMailboxAssigned,
} from "@/services/mailbox-notification.service";
import {
  mailboxHasThread,
  receivedEmailTime,
} from "@/services/mailbox-read.service";
import {
  assignMailboxThread,
  setMailboxThreadDone,
} from "@/services/mailbox-thread.service";
import { readThroughMailbox, requireReadableMailbox } from "../../../context";

const route = createRoute({
  method: "patch",
  path: "/{id}/threads/{threadId}",
  tags: ["Mailboxes"],
  description:
    "Assign a thread, mark it done or open again, or move it to another folder, for everyone who reads the Mailbox. Assigning names the assignee the caller was shown: 409 with the current one when someone else changed it. Only people who may reply can be assigned (422), and assigning gives nobody access. Done names the newest received email the caller was shown (422 when the thread received no such email), holds until newer mail is received and takes the thread out of everyone's unread count; the last click wins. A move is made in Resend: outside the inbox a thread leaves the open view and everyone's unread count, received mail brings it back from archive and trash but not from spam, mail received during a move to trash included, and Resend destroys it 30 days after it went to trash. Repeating a move is safe. A move answers with the folder the thread was in, any other change with 204. Only for people who may reply: 403 for readers, 404 for anyone else and for a thread the Mailbox does not have. A thread or email without a record is looked up in Resend: 429 with Retry-After when the Mailbox share of Resend is busy, 503 when it fails; a move may then have happened all the same.",
  request: {
    params: mailboxThreadParamsSchema,
    body: {
      required: true,
      content: { "application/json": { schema: patchMailboxThreadSchema } },
    },
  },
  responses: {
    200: jsonSuccessResponse(mailboxThreadMovedSchema, "Moved"),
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
    if ("folder" in change) {
      const from = await readThroughMailbox(
        c,
        id,
        (inbox, _userId, recheck) =>
          moveMailboxThread(inbox, threadId, change.folder, recheck),
        "reply",
      );
      return ok(c, { from });
    }
    const { caller, mailbox } = await requireReadableMailbox(c, id, "reply");
    const doneThrough = "doneThrough" in change ? change.doneThrough : null;
    const doneAt =
      doneThrough && (await receivedEmailTime(mailbox, threadId, doneThrough));
    if (!doneAt && !(await mailboxHasThread(mailbox, threadId)))
      throw notFound("Not Found");
    if (doneThrough && !doneAt)
      throw unprocessableEntity("The thread received no such email");
    const thread = { mailboxId: mailbox.id, threadId };
    if ("doneThrough" in change) {
      await setMailboxThreadDone(caller, thread, doneAt || null);
      if (doneAt) afterResponse(() => clearMailboxNotifications(thread, null));
      return empty(c);
    }
    const assigned = await assignMailboxThread(caller, thread, change);
    if (assigned) {
      const { previousUserId, assignedAt } = assigned;
      const userId = change.assigneeUserId;
      if (previousUserId)
        afterResponse(() => clearMailboxNotifications(thread, previousUserId));
      if (userId && assignedAt)
        afterResponse(() =>
          notifyMailboxAssigned(caller, thread, { userId, assignedAt }),
        );
    }
    return empty(c);
  });
}
