import * as Sentry from "@sentry/node";
import type Stripe from "stripe";

import { stripeClient } from "@/clients/stripe.client";
import {
  alertDisputeWon,
  isStripeDisputeWon,
} from "@/helpers/dispute-won-alert";
import { tryUseLiveLogger } from "@/lib/evlog";
import { handleCustomerCreatedEvent } from "@/services/stripe-customer-created.service";
import {
  getCreditsTakenForPayment,
  handleInvoicePaidEvent,
  handlePaymentReturned,
} from "@/services/stripe-invoice-credit.service";

/** The charge a refund or dispute event is about. */
function chargeRef(object: Stripe.Charge | Stripe.Dispute) {
  const { payment_intent: intent } = object;
  const charge = object.object === "dispute" ? object.charge : object;
  return {
    chargeId: typeof charge === "string" ? charge : charge.id,
    paymentIntentId: typeof intent === "string" ? intent : (intent?.id ?? null),
  };
}

export const stripeWebhookService = {
  /**
   * Dispatch a verified Stripe event to its handler. Throws on handler
   * failure so the route can respond 5xx and Stripe retries the event.
   */
  async handleEvent(event: Stripe.Event): Promise<void> {
    switch (event.type) {
      case "invoice.paid": {
        const invoice = event.data.object;
        try {
          await handleInvoicePaidEvent(invoice);
        } catch (error) {
          Sentry.captureException(error, {
            tags: {
              stripeEventType: event.type,
              invoiceId: invoice.id,
            },
            extra: {
              eventId: event.id,
              invoice: invoice.id,
              customer:
                typeof invoice.customer === "string"
                  ? invoice.customer
                  : invoice.customer?.id,
            },
          });
          throw error;
        }
        break;
      }
      case "customer.created": {
        const customer = event.data.object;
        try {
          await handleCustomerCreatedEvent(customer);
        } catch (error) {
          Sentry.captureException(error, {
            tags: {
              stripeEventType: event.type,
              customerId: customer.id,
            },
            extra: {
              eventId: event.id,
              customer: customer.id,
            },
          });
          throw error;
        }
        break;
      }
      case "charge.refunded":
      case "charge.dispute.created": {
        const { id: objectId } = event.data.object;
        try {
          // Stripe can deliver the opening after the win, and nothing gives
          // credits back then.
          if (
            event.type === "charge.dispute.created" &&
            (await stripeClient.isDisputeWon(objectId))
          ) {
            break;
          }
          await handlePaymentReturned(chargeRef(event.data.object));
        } catch (error) {
          Sentry.captureException(error, {
            tags: { stripeEventType: event.type },
            extra: { eventId: event.id, objectId },
          });
          throw error;
        }
        break;
      }
      case "charge.dispute.closed": {
        const { created, id, status } = event.data.object;
        if (!isStripeDisputeWon(status)) break;
        const payment = chargeRef(event.data.object);
        try {
          alertDisputeWon(
            "stripe",
            id,
            {
              creditsAtMost: await getCreditsTakenForPayment(
                payment,
                new Date(created * 1000),
              ),
            },
            { stripeChargeId: payment.chargeId },
          );
        } catch (error) {
          Sentry.captureException(error, {
            tags: { stripeEventType: event.type },
            extra: { eventId: event.id, objectId: id },
          });
          throw error;
        }
        break;
      }
      default: {
        // Routine, so a field on the Stripe webhook's request event.
        tryUseLiveLogger()?.set({
          stripeWebhook: { unhandledEventType: event.type },
        });
        break;
      }
    }
  },
};
