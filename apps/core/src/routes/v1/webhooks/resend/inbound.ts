import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { waitUntil } from "@vercel/functions";

import { verifyEmailWebhook } from "@/clients/email.client";
import { getEnv } from "@/config/env";
import { unauthorized, unprocessableEntity } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import { parseAddress } from "@/lib/contacts/capture-provider";
import { cusoEmailConfig, isForThisDeployment } from "@/lib/cuso-email/config";
import prisma from "@/lib/db/prisma";
import { emitCoreWarning, runAsBackgroundWork } from "@/lib/evlog";
import { defaultValidationHook } from "@/lib/hono";
import { processCusoInboundEmail } from "@/services/cuso-email-inbound.service";

const eventSchema = z.object({
  type: z.literal("email.received"),
  data: z.object({
    email_id: z.string().min(1),
    from: z.string().min(1),
    to: z.array(z.string()),
    received_for: z.array(z.string()).nullish(),
    message_id: z.string().nullish(),
  }),
});

const route = createRoute({
  method: "post",
  path: "/inbound",
  tags: ["Webhooks"],
  security: [],
  description:
    "Receive an email sent to Cuso (ADR 0093). Verifies the raw body with RESEND_INBOUND_WEBHOOK_SECRET and the svix-id, svix-timestamp and svix-signature headers, stores the email once, and checks its sender after answering. Ignores other events and mail for another deployment's reply domain. While Cuso email is not configured it stores nothing and answers received: false, so Resend keeps the webhook enabled.",
  responses: {
    200: jsonSuccessResponse(z.object({ received: z.boolean() }), "Received"),
    401: jsonErrorResponse("Invalid webhook signature"),
    422: jsonErrorResponse("Invalid webhook payload"),
    500: jsonErrorResponse("Internal Server Error"),
  },
});

const app = new OpenAPIHono({ defaultHook: defaultValidationHook });

app.openapi(route, async (c) => {
  const config = cusoEmailConfig(getEnv());
  if (!config) {
    // Without the secret nothing can be verified, so nothing is trusted or
    // stored. A failure here would make Resend retry and then disable the
    // webhook (SOKOSUMI-CORE-63).
    emitCoreWarning(
      { operation: "cuso_email_inbound" },
      {
        message: "Ignored an inbound Cuso email: Cuso email is off",
        why: "RESEND_INBOUND_WEBHOOK_SECRET, CUSO_EMAIL_FROM, CUSO_EMAIL_REPLY_DOMAIN or CUSO_EMAIL_REPLY_SECRET is unset",
        fix: "Set all four to turn Cuso email on (docs/agents/core-environment.md).",
      },
    );
    return ok(c, { received: false });
  }

  const rawBody = await c.req.text();
  let payload: ReturnType<typeof verifyEmailWebhook>;
  try {
    payload = verifyEmailWebhook({
      payload: rawBody,
      headers: {
        id: c.req.header("svix-id") ?? "",
        timestamp: c.req.header("svix-timestamp") ?? "",
        signature: c.req.header("svix-signature") ?? "",
      },
      webhookSecret: config.webhookSecret,
    });
  } catch {
    throw unauthorized("Invalid inbound email webhook signature");
  }

  if (payload?.type !== "email.received") return ok(c, { received: true });
  const parsed = eventSchema.safeParse(payload);
  if (!parsed.success) {
    throw unprocessableEntity("Invalid inbound email webhook payload");
  }
  const { data } = parsed.data;
  if (
    !isForThisDeployment(
      { receivedFor: data.received_for ?? [], to: data.to },
      config,
    )
  ) {
    return ok(c, { received: true });
  }

  const { count } = await prisma.cusoEmailMessage.createMany({
    data: {
      direction: "IN",
      providerEmailId: data.email_id,
      messageIdHeader: data.message_id ?? null,
      fromAddress:
        parseAddress(data.from, "invitation")?.email ?? data.from.toLowerCase(),
      status: "RECEIVED",
    },
    skipDuplicates: true,
  });
  // A failed run leaves the row RECEIVED; the cuso-email-inbound cron retries it.
  if (count === 1) {
    waitUntil(
      runAsBackgroundWork(() => processCusoInboundEmail(data.email_id)),
    );
  }
  return ok(c, { received: true });
});

export default app;
