import * as Sentry from "@sentry/node";
import type Stripe from "stripe";

import {
  notifyPaymentFailed,
  notifySubscriptionEnding,
  resolveBillingWalletByStripeCustomerId,
} from "@/helpers/billing-notifications";
import {
  isCancellationScheduled,
  releaseAppliedSeatReduction,
} from "@/helpers/organization-subscription-seats";
import { tryUseLiveLogger } from "@/lib/evlog";
import {
  handleCheckoutSessionCompletedEvent,
  handleSubscriptionCreatedEvent,
  handleSubscriptionDeletedEvent,
} from "@/services/stripe-backed-subscription.service";
import { stripeWebhookService } from "@/services/stripe-webhook.service";

const BILLING_STRIPE_EVENT_TYPES: ReadonlySet<Stripe.Event.Type> = new Set([
  "invoice.paid",
  "customer.created",
  "charge.refunded",
  "charge.dispute.created",
  "charge.dispute.closed",
]);

export async function handleStripeAuthWebhookOnEvent(
  event: Stripe.Event,
): Promise<void> {
  if (BILLING_STRIPE_EVENT_TYPES.has(event.type)) {
    await stripeWebhookService.handleEvent(event);
    return;
  }

  if (event.type === "checkout.session.completed") {
    const session = event.data.object;
    await runReportedStripeHandler(
      event,
      () => ({ extra: { sessionId: session.id } }),
      () => handleCheckoutSessionCompletedEvent(session),
    );
    return;
  }

  // Here and not in the plugin's onSubscriptionCreated hook: the plugin logs
  // and drops a hook error, so Stripe never retries it. A throw from onEvent
  // becomes a 400 and Stripe redelivers. The redelivery is safe because the
  // plugin skips creating a subscription row that already exists.
  if (event.type === "customer.subscription.created") {
    const subscription = event.data.object;
    await runReportedStripeHandler(
      event,
      () => ({
        tags: { stripeSubscriptionId: subscription.id },
        extra: {
          customer:
            typeof subscription.customer === "string"
              ? subscription.customer
              : subscription.customer.id,
        },
      }),
      () => handleSubscriptionCreatedEvent(subscription),
    );
    return;
  }

  if (event.type === "customer.subscription.deleted") {
    const subscription = event.data.object;
    await runReportedStripeHandler(
      event,
      () => ({
        tags: { stripeSubscriptionId: subscription.id },
        extra: {
          customer:
            typeof subscription.customer === "string"
              ? subscription.customer
              : subscription.customer.id,
          subscription: subscription.id,
        },
      }),
      () => handleSubscriptionDeletedEvent(subscription),
    );
    return;
  }

  // The two notifications and the schedule release below are best-effort and
  // never throw: a retry from Stripe would replay the plugin's own subscription
  // handling for work that cannot be worth it.
  if (event.type === "invoice.payment_failed") {
    const invoice = event.data.object;
    const wallet = await resolveWalletOrReport(invoice.customer, event);

    if (wallet && invoice.id) {
      await notifyPaymentFailed(wallet, { invoiceId: invoice.id });
    }
    return;
  }

  if (event.type === "customer.subscription.updated") {
    const subscription = event.data.object;
    const previous = event.data.previous_attributes;
    // Stripe lists only the attributes that changed. A cancellation is
    // scheduled by cancel_at_period_end (classic billing mode) or by cancel_at
    // alone (flexible billing mode), so tell the wallet when either one moves
    // the subscription from not ending to ending. A resumed and re-cancelled
    // subscription is told again, under the same event id when the date is
    // the same.
    const setToEnd =
      (previous?.cancel_at_period_end === false &&
        subscription.cancel_at_period_end) ||
      (previous !== undefined &&
        !isCancellationScheduled({
          cancel_at_period_end:
            "cancel_at_period_end" in previous
              ? previous.cancel_at_period_end
              : subscription.cancel_at_period_end,
          cancel_at:
            "cancel_at" in previous
              ? previous.cancel_at
              : subscription.cancel_at,
        }) &&
        isCancellationScheduled(subscription));

    if (setToEnd) {
      const wallet = await resolveWalletOrReport(subscription.customer, event);

      if (wallet) {
        await notifySubscriptionEnding(wallet, {
          stripeSubscriptionId: subscription.id,
          cancelAt: subscription.cancel_at,
        });
      }
    }

    await runReportedStripeHandler(
      event,
      () => ({
        tags: { stripeSubscriptionId: subscription.id },
        rethrow: false,
      }),
      () => releaseAppliedSeatReduction(subscription),
    );
    return;
  }

  // Routine, so a field on the Stripe webhook's request event.
  tryUseLiveLogger()?.set({
    stripeWebhook: { unhandledEventType: event.type },
  });
}

interface StripeHandlerFailureReport {
  tags?: Record<string, string>;
  extra?: Record<string, string>;
  /** False only for best-effort work that must not make Stripe redeliver. */
  rethrow?: boolean;
}

/**
 * Capture a handler failure on the Stripe event. Rethrows unless `rethrow`
 * is false. `report` runs only after the handler throws.
 */
async function runReportedStripeHandler(
  event: Stripe.Event,
  report: () => StripeHandlerFailureReport,
  run: () => Promise<unknown>,
): Promise<void> {
  try {
    await run();
  } catch (error) {
    const failure = report();
    Sentry.captureException(error, {
      tags: {
        stripeEventType: event.type,
        ...failure.tags,
      },
      extra: {
        eventId: event.id,
        ...failure.extra,
      },
    });
    if (failure.rethrow === false) {
      return;
    }
    throw error;
  }
}

/** The wallet behind a Stripe customer field, or null with the miss reported. */
async function resolveWalletOrReport(
  customer: string | Stripe.Customer | Stripe.DeletedCustomer | null,
  event: Stripe.Event,
) {
  const stripeCustomerId =
    typeof customer === "string" ? customer : (customer?.id ?? null);

  if (!stripeCustomerId) {
    return null;
  }

  try {
    return await resolveBillingWalletByStripeCustomerId(stripeCustomerId);
  } catch (error) {
    Sentry.captureException(error, {
      tags: { stripeEventType: event.type },
      extra: { eventId: event.id, stripeCustomerId },
    });
    return null;
  }
}
