import { createRoute } from "@hono/zod-openapi";

import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { mailboxListSchema } from "@/schemas/mailbox.schema";
import { listMailboxes } from "@/services/mailbox-read.service";
import { requireMailboxCaller } from "./context";

const route = createRoute({
  method: "get",
  path: "/",
  tags: ["Mailboxes"],
  description:
    "The live Mailboxes of the active Workspace the caller reads, with their level. Owners and admins also see the others with access null (no read), the cap and the count. unreadThreadCount is the caller's own, null without read. 404 when there is none the caller reads or manages. Database-only.",
  responses: {
    200: jsonSuccessResponse(mailboxListSchema, "Mailboxes"),
    401: jsonErrorResponse("Unauthorized"),
    404: jsonErrorResponse("Not Found"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const caller = await requireMailboxCaller(c);
    return ok(c, mailboxListSchema.parse(await listMailboxes(caller)));
  });
}
