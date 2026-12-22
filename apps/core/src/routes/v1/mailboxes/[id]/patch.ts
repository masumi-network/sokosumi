import { createRoute } from "@hono/zod-openapi";

import { jsonErrorResponse } from "@/helpers/openapi";
import { empty } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  mailboxIdParamsSchema,
  patchMailboxSchema,
} from "@/schemas/mailbox.schema";
import { setMailboxSharedWithEveryone } from "@/services/mailbox-roster.service";
import { requireMailboxManager } from "../context";

const route = createRoute({
  method: "patch",
  path: "/{id}",
  tags: ["Mailboxes"],
  description:
    "Share the Mailbox with everyone, or stop: while sharedWithEveryone is true, every organization member with a verified email reads and replies, on the roster or not. The roster is kept. Organization owners and admins only; anyone else gets 404.",
  request: {
    params: mailboxIdParamsSchema,
    body: {
      required: true,
      content: { "application/json": { schema: patchMailboxSchema } },
    },
  },
  responses: {
    204: { description: "Saved" },
    401: jsonErrorResponse("Unauthorized"),
    404: jsonErrorResponse("Not Found"),
    409: jsonErrorResponse("Conflict"),
    422: jsonErrorResponse("Unprocessable Entity"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { id } = c.req.valid("param");
    const { sharedWithEveryone } = c.req.valid("json");
    const caller = await requireMailboxManager(c, id);
    await setMailboxSharedWithEveryone(caller, id, sharedWithEveryone);
    return empty(c);
  });
}
