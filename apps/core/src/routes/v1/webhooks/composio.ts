import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";

import { getComposio } from "@/clients/composio.client";
import { unauthorized } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import { defaultValidationHook } from "@/lib/hono";
import {
  changeTriggerProvider,
  changeWebhookSecret,
} from "@/services/connected-calendar-changes";
import { connectedCalendarEvents } from "@/services/connected-calendar-events";

/** A trigger event is a few kilobytes; anything far larger is not Composio's. */
const MAX_BODY_BYTES = 256 * 1024;

const route = createRoute({
  method: "post",
  path: "/composio",
  tags: ["Webhooks"],
  security: [],
  description:
    "Receive Composio trigger events (ADR 0089, Change notifications). Verifies the raw body with COMPOSIO_WEBHOOK_SECRET and the webhook-id, webhook-timestamp and webhook-signature headers, then marks the synced calendar of a Google Calendar or Outlook change event due and syncs it shortly after; the event's contents are not read or kept. Other events, unknown accounts and calendars not synced are ignored. While the secret is unset it answers received: false and does nothing.",
  responses: {
    200: jsonSuccessResponse(z.object({ received: z.boolean() }), "Received"),
    401: jsonErrorResponse("Invalid webhook signature"),
    500: jsonErrorResponse("Internal Server Error"),
  },
});

const app = new OpenAPIHono({ defaultHook: defaultValidationHook });

app.openapi(route, async (c) => {
  const secret = changeWebhookSecret();
  const composio = secret ? await getComposio() : null;
  // Nothing can be verified, so nothing is trusted or read.
  if (!secret || !composio) return ok(c, { received: false });

  let event: Awaited<ReturnType<typeof composio.triggers.verifyWebhook>>;
  try {
    event = await composio.triggers.verifyWebhook({
      id: c.req.header("webhook-id") ?? "",
      timestamp: c.req.header("webhook-timestamp") ?? "",
      signature: c.req.header("webhook-signature") ?? "",
      payload: await c.req.text(),
      secret,
      maxBodyBytes: MAX_BODY_BYTES,
    });
  } catch {
    throw unauthorized("Invalid Composio webhook signature");
  }

  const provider = changeTriggerProvider(event.payload.triggerSlug);
  const accountId = event.payload.metadata.connectedAccount.id;
  // Only the account the event names is used: which calendar to sync again.
  if (provider && accountId)
    await connectedCalendarEvents.noteChange(accountId, provider);
  return ok(c, { received: true });
});

export default app;
