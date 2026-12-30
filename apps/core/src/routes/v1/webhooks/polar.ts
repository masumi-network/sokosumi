import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";

import { getPolarDispute, verifyPolarWebhook } from "@/clients/polar.client";
import {
  alertDisputeUnread,
  alertDisputeWon,
} from "@/helpers/dispute-won-alert";
import { forbidden, serviceUnavailable } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { accepted, ok } from "@/helpers/response";
import { defaultValidationHook } from "@/lib/hono";
import {
  disputeAdOrder,
  grantAdPurchase,
  isAdPurchase,
  reverseAdOrder,
} from "@/services/cmo-ad-payment.service";
import { handlePolarTopUpPaid } from "@/services/cmo-top-up.service";
import { reportPolarEventToGa4 } from "@/services/ga4-measurement.service";
import {
  getTakenForPolarOrder,
  handlePolarOrderPaid,
  handlePolarPlanChangePaid,
  handlePolarSubscriptionEvent,
  isPolarSubscriptionEvent,
  takeBackPolarOrderCredits,
} from "@/services/polar-subscription.service";

const receivedSchema = z.object({ received: z.boolean() });

const route = createRoute({
  method: "post",
  path: "/polar",
  tags: ["Webhooks"],
  security: [],
  description:
    "Receive Polar events for CMO subscriptions and Project top-ups. Verifies the raw body with POLAR_WEBHOOK_SECRET and the webhook-id, webhook-timestamp and webhook-signature headers. Acknowledges event types it does not handle with 202.",
  responses: {
    200: jsonSuccessResponse(receivedSchema, "Received"),
    202: {
      description: "Event type not handled",
      content: { "application/json": { schema: receivedSchema } },
    },
    403: jsonErrorResponse("Invalid webhook signature"),
    500: jsonErrorResponse("Internal Server Error"),
    503: jsonErrorResponse("Polar is not configured"),
  },
});

const app = new OpenAPIHono({ defaultHook: defaultValidationHook });

app.openapi(route, async (c) => {
  const verified = await verifyPolarWebhook(await c.req.text(), {
    "webhook-id": c.req.header("webhook-id") ?? "",
    "webhook-timestamp": c.req.header("webhook-timestamp") ?? "",
    "webhook-signature": c.req.header("webhook-signature") ?? "",
  });
  if (verified.isErr()) {
    if (verified.error === "not_configured") {
      throw serviceUnavailable("Polar is not configured");
    }
    if (verified.error === "invalid_signature") {
      throw forbidden("Invalid Polar webhook signature");
    }
    return accepted(c, { received: true });
  }
  const event = verified.value;
  // The Polar events Core acts on; every other type is acknowledged with 202.
  if (event.type === "order.paid") {
    // A one-time purchase is a Project top-up; a plan change has its own
    // grant; every other order is a plan's month.
    if (isAdPurchase(event.data)) {
      await grantAdPurchase(event.data, new Date(event.timestamp));
      return ok(c, { received: true });
    }
    if (event.data.billing_reason === "purchase") {
      await handlePolarTopUpPaid(event);
    } else if (event.data.billing_reason === "subscription_update") {
      await handlePolarPlanChangePaid(event);
    } else {
      await handlePolarOrderPaid(event);
    }
  } else if (event.type === "order.refunded") {
    if (isAdPurchase(event.data)) {
      await reverseAdOrder(event.data, new Date(event.timestamp));
      return ok(c, { received: true });
    }
    await takeBackPolarOrderCredits(event.data.id, new Date(event.timestamp));
    // A refund can outlive the product and its metadata. Match by the stored order ID.
    await reverseAdOrder(event.data, new Date(event.timestamp));
  } else if (
    event.type === "dispute.created" ||
    event.type === "dispute.updated"
  ) {
    const { created_at: openedAt, id, order_id: orderId, status } = event.data;
    const getTaken = () => getTakenForPolarOrder(orderId, new Date(openedAt));
    if (status === "won") {
      alertDisputeWon("polar", id, await getTaken(), { polarOrderId: orderId });
      return ok(c, { received: true });
    }
    // Polar can deliver the opening after the win, and nothing gives credits
    // back then.
    const dispute = await getPolarDispute(id);
    if (dispute?.status !== "won") {
      const at = new Date(event.timestamp);
      await takeBackPolarOrderCredits(orderId, at);
      await disputeAdOrder(orderId, at);
      // A lost dispute stays lost, so its event is enough.
      if (!dispute && status !== "lost") {
        alertDisputeUnread(id, await getTaken(), { polarOrderId: orderId });
      }
    }
    return ok(c, { received: true });
  } else if (isPolarSubscriptionEvent(event)) {
    await handlePolarSubscriptionEvent(event);
  } else {
    return accepted(c, { received: true });
  }
  // After Core's own work: a delivery Polar retries may report again, and the
  // order id as transaction_id lets GA4 drop the duplicate purchase.
  await reportPolarEventToGa4(event);
  return ok(c, { received: true });
});

export default app;
