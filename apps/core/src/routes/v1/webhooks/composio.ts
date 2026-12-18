import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { bodyLimit } from "hono/body-limit";

import { getComposio } from "@/clients/composio.client";
import { payloadTooLarge, unauthorized } from "@/helpers/error";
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
/** The SDK's signature window; a delivery is remembered a little past it. */
const SIGNATURE_TOLERANCE_S = 300;
const CLOCK_SKEW_S = 60;

const route = createRoute({
  method: "post",
  path: "/composio",
  tags: ["Webhooks"],
  security: [],
  description:
    "Receive Composio trigger events (ADR 0089, Change notifications). Verifies the raw body with COMPOSIO_WEBHOOK_SECRET and the webhook-id, webhook-timestamp and webhook-signature headers, then marks the synced calendar of a Google Calendar or Outlook change event and syncs it once due (10 s after, at least 60 s after its last read); a replayed webhook-id does nothing; the event's contents are not read or kept. Other events, unknown accounts and calendars not synced are ignored. While the secret is unset it answers received: false and does nothing. A body over 256 KB answers 413 before it is read.",
  responses: {
    200: jsonSuccessResponse(z.object({ received: z.boolean() }), "Received"),
    401: jsonErrorResponse("Invalid webhook signature"),
    413: jsonErrorResponse("Body over 256 KB"),
    500: jsonErrorResponse("Internal Server Error"),
  },
});

const app = new OpenAPIHono({ defaultHook: defaultValidationHook });

const limitBody = bodyLimit({
  maxSize: MAX_BODY_BYTES,
  onError: () => {
    throw payloadTooLarge("A Composio webhook is at most 256 KB");
  },
});

app.post("/composio", async (c, next) => {
  if (!changeWebhookSecret()) return ok(c, { received: false });
  // Before anything reads the body: a stream without Content-Length is cut too.
  return limitBody(c, next);
});

app.openapi(route, async (c) => {
  const secret = changeWebhookSecret();
  const composio = secret ? await getComposio() : null;
  // Nothing can be verified, so nothing is trusted or read.
  if (!secret || !composio) return ok(c, { received: false });

  const deliveryId = c.req.header("webhook-id") ?? "";
  const timestamp = c.req.header("webhook-timestamp") ?? "";
  let event: Awaited<ReturnType<typeof composio.triggers.verifyWebhook>>;
  try {
    event = await composio.triggers.verifyWebhook({
      id: deliveryId,
      timestamp,
      tolerance: SIGNATURE_TOLERANCE_S,
      signature: c.req.header("webhook-signature") ?? "",
      payload: await c.req.text(),
      secret,
      maxBodyBytes: MAX_BODY_BYTES,
    });
  } catch {
    throw unauthorized("Invalid Composio webhook signature");
  }

  const provider = changeTriggerProvider(event.payload.triggerSlug);
  if (!provider) return ok(c, { received: true });
  // Only the account the event names is used: which calendar to sync again.
  const composioAccountId = event.payload.metadata?.connectedAccount?.id;
  if (composioAccountId)
    await connectedCalendarEvents.noteChange({
      composioAccountId,
      provider,
      deliveryId,
      deliveryExpiresAt: new Date(
        (Number(timestamp) + SIGNATURE_TOLERANCE_S + CLOCK_SKEW_S) * 1000,
      ),
    });
  return ok(c, { received: true });
});

export default app;
