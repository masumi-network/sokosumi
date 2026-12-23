import { createRoute } from "@hono/zod-openapi";

import { jsonErrorResponse } from "@/helpers/openapi";
import { empty } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { mailboxMemberParamsSchema } from "@/schemas/mailbox.schema";
import { removeMailboxMember } from "@/services/mailbox-roster.service";
import { requireMailboxCaller } from "../../../context";

const route = createRoute({
  method: "delete",
  path: "/{id}/members/{userId}",
  tags: ["Mailboxes"],
  description:
    "Take a person off the Mailbox's roster. From their next request they no longer read it, unless it is shared with everyone. Idempotent. Organization owners and admins only; anyone else gets 404.",
  request: { params: mailboxMemberParamsSchema },
  responses: {
    204: { description: "Removed" },
    401: jsonErrorResponse("Unauthorized"),
    404: jsonErrorResponse("Not Found"),
    409: jsonErrorResponse("Conflict"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { id, userId } = c.req.valid("param");
    const caller = await requireMailboxCaller(c);
    await removeMailboxMember(caller, id, userId);
    return empty(c);
  });
}
