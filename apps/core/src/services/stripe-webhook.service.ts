import * as Sentry from "@sentry/node";
import type Stripe from "stripe";

import { alertDisputeWon } from "@/helpers/dispute-won-alert";
import { tryUseLiveLogger } from "@/lib/evlog";
import { handleCustomerCreatedEvent } from "@/services/stripe-customer-created.service";
import {
  handleInvoicePaidEvent,
  handlePaymentReturned,
} from "@/services/stripe-invoice-credit.service";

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
        const { id: objectId, payment_intent: intent } = event.data.object;
        if (!intent) break;
        try {
          await handlePaymentReturned(
            typeof intent === "string" ? intent : intent.id,
          );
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
        const { id, charge, status } = event.data.object;
        // `warning_closed`: an inquiry that never became a chargeback.
        if (status === "won" || status === "warning_closed") {
          alertDisputeWon("stripe", id, {
            stripeChargeId: typeof charge === "string" ? charge : charge.id,
          });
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
