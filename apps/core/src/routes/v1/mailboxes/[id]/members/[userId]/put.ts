import { createRoute } from "@hono/zod-openapi";

import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  mailboxMemberParamsSchema,
  mailboxMemberSchema,
  putMailboxMemberSchema,
} from "@/schemas/mailbox.schema";
import { setMailboxMember } from "@/services/mailbox-roster.service";
import { requireMailboxManager } from "../../../context";

const route = createRoute({
  method: "put",
  path: "/{id}/members/{userId}",
  tags: ["Mailboxes"],
  description:
    "Add an Organization member with a verified email to the Mailbox, or set their level. Idempotent. Organization owners and admins only; anyone else gets 404. 422 when the person is not a verified member.",
  request: {
    params: mailboxMemberParamsSchema,
    body: {
      required: true,
      content: { "application/json": { schema: putMailboxMemberSchema } },
    },
  },
  responses: {
    200: jsonSuccessResponse(mailboxMemberSchema, "Roster member"),
    401: jsonErrorResponse("Unauthorized"),
    404: jsonErrorResponse("Not Found"),
    409: jsonErrorResponse("Conflict"),
    422: jsonErrorResponse("Unprocessable Entity"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { id, userId } = c.req.valid("param");
    const { access } = c.req.valid("json");
    const caller = await requireMailboxManager(c, id);
    return ok(
      c,
      mailboxMemberSchema.parse(
        await setMailboxMember(caller, id, userId, access),
      ),
    );
  });
}
