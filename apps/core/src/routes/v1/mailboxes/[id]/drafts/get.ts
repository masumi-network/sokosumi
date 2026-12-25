import { createRoute } from "@hono/zod-openapi";

import { getEnv } from "@/config/env";
import { notFound } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  mailboxDraftListSchema,
  mailboxIdParamsSchema,
} from "@/schemas/mailbox.schema";
import { listMailboxDrafts } from "@/services/mailbox-read.service";
import { noStore, readThroughMailbox } from "../../context";

const route = createRoute({
  method: "get",
  path: "/{id}/drafts",
  tags: ["Mailboxes"],
  description:
    "The Mailbox's unsent drafts, last changed first, those written in Resend included: at most the newest 100, and hasMore when Resend has others. One written in Resend shows up a few minutes after its last change there, or at once when Resend reports it. One whose first save was not confirmed is left out. Only for those who may reply: 403 for readers, 404 while MAILBOX_COMPOSE_ENABLED is off. inboxDeleted says the inbox itself was deleted in Resend. Resend's part is cached for a minute and refreshed in the background, so a subject or snippet can be that old; 429 with Retry-After when the Mailbox share of Resend is busy, 503 when Resend fails a read nothing cached can answer.",
  request: { params: mailboxIdParamsSchema },
  responses: {
    200: jsonSuccessResponse(mailboxDraftListSchema, "Drafts"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
    429: jsonErrorResponse("Too Many Requests"),
    503: jsonErrorResponse("Resend failed; try again shortly"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { id } = c.req.valid("param");
    noStore(c);
    // First, so a reader's 403 does not tell that drafts exist.
    if (!getEnv().MAILBOX_COMPOSE_ENABLED) throw notFound("Not Found");
    const list = await readThroughMailbox(c, id, listMailboxDrafts, "reply");
    return ok(c, mailboxDraftListSchema.parse(list));
  });
}
