import { createRoute } from "@hono/zod-openapi";

import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  mailboxIdParamsSchema,
  mailboxMembersSchema,
} from "@/schemas/mailbox.schema";
import { listMailboxMembers } from "@/services/mailbox-roster.service";
import { requireMailboxCaller } from "../../context";

const route = createRoute({
  method: "get",
  path: "/{id}/members",
  tags: ["Mailboxes"],
  description:
    "The Mailbox's roster with each person's level. Organization owners and admins only; anyone else gets 404. Managing does not grant reading. gateOpen tells whether the roster entry counts yet; sharing with everyone does not depend on it. Read under the same locks as a change. Database-only.",
  request: { params: mailboxIdParamsSchema },
  responses: {
    200: jsonSuccessResponse(mailboxMembersSchema, "Roster"),
    401: jsonErrorResponse("Unauthorized"),
    404: jsonErrorResponse("Not Found"),
    409: jsonErrorResponse("Conflict"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { id } = c.req.valid("param");
    const caller = await requireMailboxCaller(c);
    return ok(
      c,
      mailboxMembersSchema.parse(await listMailboxMembers(caller, id)),
    );
  });
}
