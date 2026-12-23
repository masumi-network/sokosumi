import { createRoute } from "@hono/zod-openapi";

import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { resolveMailboxCaller } from "@/lib/mailbox/access";
import { mailboxAvailabilitySchema } from "@/schemas/mailbox.schema";
import { noStore } from "../context";

const route = createRoute({
  method: "get",
  path: "/availability",
  tags: ["Mailboxes"],
  description:
    "Whether the caller reads or manages a shared Mailbox in the active Workspace (ADR 0098). Only a browser session that impersonates nobody, with a verified email, in an Organization workspace it is a member of, gets enabled: true, and only when they are on the roster of a Mailbox there, one is shared with everyone, or they are an owner or admin and there is one to manage; everything else, other credentials included, gets enabled: false. Database-only.",
  responses: {
    200: jsonSuccessResponse(mailboxAvailabilitySchema, "Availability"),
    401: jsonErrorResponse("Unauthorized"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    noStore(c);
    const caller = await resolveMailboxCaller(
      c.var.authContext,
      c.var.workspaceContext,
    );
    return ok(
      c,
      mailboxAvailabilitySchema.parse({
        enabled: caller !== null,
        canManage: caller?.canManage ?? false,
      }),
    );
  });
}
