import { createRoute } from "@hono/zod-openapi";

import { notFound } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  mailboxAssigneesSchema,
  mailboxIdParamsSchema,
} from "@/schemas/mailbox.schema";
import { listMailboxAssignees } from "@/services/mailbox-thread.service";
import { requireReadableMailbox } from "../../context";

const route = createRoute({
  method: "get",
  path: "/{id}/assignees",
  tags: ["Mailboxes"],
  description:
    "Everyone a thread of the Mailbox can be assigned to: whoever may reply from it, by roster or because it is shared with everyone. Only for those people themselves: 403 for readers, 404 for anyone else. Database-only.",
  request: { params: mailboxIdParamsSchema },
  responses: {
    200: jsonSuccessResponse(mailboxAssigneesSchema, "People"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { id } = c.req.valid("param");
    const { caller, mailbox } = await requireReadableMailbox(c, id, "reply");
    const people = await listMailboxAssignees(mailbox.id, caller.userId);
    // The caller is always one of them, unless they just lost the access.
    if (people.length === 0) throw notFound("Not Found");
    return ok(c, mailboxAssigneesSchema.parse(people));
  });
}
