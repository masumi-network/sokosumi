import { beforeEach, describe, expect, it, vi } from "vitest";
import { coreLogEvents } from "@/test/core-log";
import { inRequest } from "@/test/in-request";

const handleEventMock = vi.fn();
const handleSubscriptionDeletedEventMock = vi.fn();
const handleCheckoutSessionCompletedEventMock = vi.fn();
const handleSubscriptionCreatedEventMock = vi.fn();
const captureExceptionMock = vi.fn();
const notifyPaymentFailedMock = vi.fn();
const notifySubscriptionEndingMock = vi.fn();
const resolveBillingWalletByStripeCustomerIdMock = vi.fn();
const releaseAppliedSeatReductionMock = vi.fn();

vi.mock("@sentry/node", () => ({
  captureException: (...args: unknown[]) => captureExceptionMock(...args),
}));

vi.mock("@/helpers/billing-notifications", () => ({
  notifyPaymentFailed: (...args: unknown[]) => notifyPaymentFailedMock(...args),
  notifySubscriptionEnding: (...args: unknown[]) =>
    notifySubscriptionEndingMock(...args),
  resolveBillingWalletByStripeCustomerId: (...args: unknown[]) =>
    resolveBillingWalletByStripeCustomerIdMock(...args),
}));

vi.mock("@/services/stripe-webhook.service", () => ({
  stripeWebhookService: {
    handleEvent: (...args: unknown[]) => handleEventMock(...args),
  },
}));

vi.mock("@/services/stripe-backed-subscription.service", () => ({
  handleSubscriptionDeletedEvent: (...args: unknown[]) =>
    handleSubscriptionDeletedEventMock(...args),
  handleCheckoutSessionCompletedEvent: (...args: unknown[]) =>
    handleCheckoutSessionCompletedEventMock(...args),
  handleSubscriptionCreatedEvent: (...args: unknown[]) =>
    handleSubscriptionCreatedEventMock(...args),
}));

vi.mock("@/helpers/organization-subscription-seats", async () => {
  const actual = await vi.importActual<
    typeof import("@/helpers/organization-subscription-seats")
  >("@/helpers/organization-subscription-seats");
  return {
    isCancellationScheduled: actual.isCancellationScheduled,
    releaseAppliedSeatReduction: (...args: unknown[]) =>
      releaseAppliedSeatReductionMock(...args),
  };
});

import { handleStripeAuthWebhookOnEvent } from "./stripe-auth-webhook-on-event";

describe("handleStripeAuthWebhookOnEvent", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    releaseAppliedSeatReductionMock.mockResolvedValue(undefined);
    handleEventMock.mockResolvedValue(undefined);
    handleSubscriptionDeletedEventMock.mockResolvedValue(undefined);
    handleCheckoutSessionCompletedEventMock.mockResolvedValue(undefined);
    handleSubscriptionCreatedEventMock.mockResolvedValue(undefined);
    resolveBillingWalletByStripeCustomerIdMock.mockResolvedValue({
      userId: "user-1",
      organizationId: null,
    });
  });

  it("tells the wallet behind a failed invoice payment", async () => {
    await handleStripeAuthWebhookOnEvent({
      id: "evt_failed",
      type: "invoice.payment_failed",
      data: { object: { id: "in_failed", customer: "cus_123" } },
    } as never);

    expect(resolveBillingWalletByStripeCustomerIdMock).toHaveBeenCalledWith(
      "cus_123",
    );
    expect(notifyPaymentFailedMock).toHaveBeenCalledWith(
      { userId: "user-1", organizationId: null },
      { invoiceId: "in_failed" },
    );
    expect(handleEventMock).not.toHaveBeenCalled();
  });

  it("tells nobody about a failed payment for a customer Sokosumi does not hold", async () => {
    resolveBillingWalletByStripeCustomerIdMock.mockResolvedValue(null);

    await handleStripeAuthWebhookOnEvent({
      id: "evt_failed",
      type: "invoice.payment_failed",
      data: { object: { id: "in_failed", customer: "cus_stranger" } },
    } as never);

    expect(notifyPaymentFailedMock).not.toHaveBeenCalled();
  });

  /**
   * The wallet lookup failing must not fail the webhook: Stripe would retry
   * and replay the plugin's own subscription handling for a notification.
   */
  it("reports a wallet lookup failure and still returns", async () => {
    const failure = new Error("db down");
    resolveBillingWalletByStripeCustomerIdMock.mockRejectedValue(failure);

    await expect(
      handleStripeAuthWebhookOnEvent({
        id: "evt_failed",
        type: "invoice.payment_failed",
        data: { object: { id: "in_failed", customer: "cus_123" } },
      } as never),
    ).resolves.toBeUndefined();

    expect(captureExceptionMock).toHaveBeenCalledWith(
      failure,
      expect.objectContaining({
        tags: { stripeEventType: "invoice.payment_failed" },
        extra: { eventId: "evt_failed", stripeCustomerId: "cus_123" },
      }),
    );
    expect(notifyPaymentFailedMock).not.toHaveBeenCalled();
  });

  it("lets go of a seat reduction on a subscription update", async () => {
    const subscription = {
      id: "sub_1",
      customer: "cus_123",
      schedule: "sub_sched_1",
    };

    await handleStripeAuthWebhookOnEvent({
      id: "evt_updated",
      type: "customer.subscription.updated",
      data: { object: subscription, previous_attributes: {} },
    } as never);

    expect(releaseAppliedSeatReductionMock).toHaveBeenCalledWith(subscription);
  });

  /** A retry would replay the plugin's own subscription handling. */
  it("reports a failed schedule release and still returns", async () => {
    const failure = new Error("Stripe is unavailable");
    releaseAppliedSeatReductionMock.mockRejectedValue(failure);

    await expect(
      handleStripeAuthWebhookOnEvent({
        id: "evt_updated",
        type: "customer.subscription.updated",
        data: {
          object: { id: "sub_1", customer: "cus_123", schedule: "sub_sched_1" },
          previous_attributes: {},
        },
      } as never),
    ).resolves.toBeUndefined();

    expect(captureExceptionMock).toHaveBeenCalledWith(failure, {
      tags: {
        stripeEventType: "customer.subscription.updated",
        stripeSubscriptionId: "sub_1",
      },
      extra: { eventId: "evt_updated" },
    });
  });

  it("tells the wallet when a subscription is set to end at period end", async () => {
    await handleStripeAuthWebhookOnEvent({
      id: "evt_sub_updated",
      type: "customer.subscription.updated",
      data: {
        object: {
          id: "sub_123",
          customer: { id: "cus_123" },
          cancel_at_period_end: true,
          cancel_at: 1_800_000_000,
        },
        previous_attributes: { cancel_at_period_end: false },
      },
    } as never);

    expect(resolveBillingWalletByStripeCustomerIdMock).toHaveBeenCalledWith(
      "cus_123",
    );
    expect(notifySubscriptionEndingMock).toHaveBeenCalledWith(
      { userId: "user-1", organizationId: null },
      { stripeSubscriptionId: "sub_123", cancelAt: 1_800_000_000 },
    );
  });

  it.each([
    {
      name: "flexible billing mode sets only cancel_at",
      previous_attributes: { cancel_at: null },
      cancel_at_period_end: false,
    },
    {
      name: "classic billing mode sets both fields",
      previous_attributes: { cancel_at: null, cancel_at_period_end: false },
      cancel_at_period_end: true,
    },
  ])("tells the wallet once when $name", async (variant) => {
    await handleStripeAuthWebhookOnEvent({
      id: "evt_sub_updated",
      type: "customer.subscription.updated",
      data: {
        object: {
          id: "sub_123",
          customer: "cus_123",
          cancel_at_period_end: variant.cancel_at_period_end,
          cancel_at: 1_800_000_000,
        },
        previous_attributes: variant.previous_attributes,
      },
    } as never);

    expect(notifySubscriptionEndingMock).toHaveBeenCalledTimes(1);
    expect(notifySubscriptionEndingMock).toHaveBeenCalledWith(
      { userId: "user-1", organizationId: null },
      { stripeSubscriptionId: "sub_123", cancelAt: 1_800_000_000 },
    );
  });

  it.each([
    {
      name: "a cancellation moved to another date",
      previous_attributes: { cancel_at: 1_700_000_000 },
      cancel_at_period_end: false,
      cancel_at: 1_800_000_000,
    },
    {
      name: "a flexible-mode cancellation that was resumed",
      previous_attributes: { cancel_at: 1_800_000_000 },
      cancel_at_period_end: false,
      cancel_at: null,
    },
  ])("says nothing about $name", async (variant) => {
    await handleStripeAuthWebhookOnEvent({
      id: "evt_sub_updated",
      type: "customer.subscription.updated",
      data: {
        object: {
          id: "sub_123",
          customer: "cus_123",
          cancel_at_period_end: variant.cancel_at_period_end,
          cancel_at: variant.cancel_at,
        },
        previous_attributes: variant.previous_attributes,
      },
    } as never);

    expect(notifySubscriptionEndingMock).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: "a subscription that stays set to end",
      previous_attributes: { items: {} },
      cancel_at_period_end: true,
    },
    {
      name: "a subscription that was resumed",
      previous_attributes: { cancel_at_period_end: true },
      cancel_at_period_end: false,
    },
    {
      name: "an update Stripe sent with no previous attributes",
      previous_attributes: undefined,
      cancel_at_period_end: true,
    },
  ])("says nothing about $name", async (variant) => {
    await handleStripeAuthWebhookOnEvent({
      id: "evt_sub_updated",
      type: "customer.subscription.updated",
      data: {
        object: {
          id: "sub_123",
          customer: "cus_123",
          cancel_at_period_end: variant.cancel_at_period_end,
          cancel_at: null,
        },
        previous_attributes: variant.previous_attributes,
      },
    } as never);

    expect(resolveBillingWalletByStripeCustomerIdMock).not.toHaveBeenCalled();
    expect(notifySubscriptionEndingMock).not.toHaveBeenCalled();
  });

  it.each([
    "invoice.paid",
    "customer.created",
    "charge.refunded",
    "charge.dispute.created",
    "charge.dispute.closed",
  ] as const)("routes %s through stripeWebhookService", async (type) => {
    const event = {
      id: "evt_billing",
      type,
      data: { object: { id: "obj_123" } },
    } as never;

    await handleStripeAuthWebhookOnEvent(event);

    expect(handleEventMock).toHaveBeenCalledWith(event);
    expect(handleSubscriptionDeletedEventMock).not.toHaveBeenCalled();
  });

  it("leaves an event it does not handle out of billing", async () => {
    await inRequest(() =>
      handleStripeAuthWebhookOnEvent({
        id: "evt_customer_updated",
        type: "customer.updated",
        data: { object: { id: "cus_123" } },
      } as never),
    );

    expect(handleEventMock).not.toHaveBeenCalled();
    // Routine, so a field on the webhook's request event.
    expect(coreLogEvents()).toEqual([
      expect.objectContaining({
        stripeWebhook: { unhandledEventType: "customer.updated" },
      }),
    ]);
  });

  it("handles checkout.session.completed", async () => {
    const session = { id: "cs_123", subscription: "sub_123" };

    await handleStripeAuthWebhookOnEvent({
      id: "evt_checkout",
      type: "checkout.session.completed",
      data: { object: session },
    } as never);

    expect(handleCheckoutSessionCompletedEventMock).toHaveBeenCalledWith(
      session,
    );
    expect(handleEventMock).not.toHaveBeenCalled();
  });

  it("reports a failed checkout completion and rethrows so Stripe retries", async () => {
    const failure = new Error("checkout failed");
    handleCheckoutSessionCompletedEventMock.mockRejectedValue(failure);

    await expect(
      handleStripeAuthWebhookOnEvent({
        id: "evt_checkout",
        type: "checkout.session.completed",
        data: { object: { id: "cs_123", subscription: "sub_123" } },
      } as never),
    ).rejects.toBe(failure);

    expect(captureExceptionMock).toHaveBeenCalledWith(failure, {
      tags: { stripeEventType: "checkout.session.completed" },
      extra: { eventId: "evt_checkout", sessionId: "cs_123" },
    });
  });

  it("handles a created subscription that has no customer", async () => {
    const subscription = { id: "sub_123" };

    await handleStripeAuthWebhookOnEvent({
      id: "evt_sub_created",
      type: "customer.subscription.created",
      data: { object: subscription },
    } as never);

    expect(handleSubscriptionCreatedEventMock).toHaveBeenCalledWith(
      subscription,
    );
  });

  it("handles customer.subscription.created", async () => {
    const subscription = { id: "sub_123", customer: "cus_123" };
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});

    try {
      await handleStripeAuthWebhookOnEvent({
        id: "evt_sub_created",
        type: "customer.subscription.created",
        data: { object: subscription },
      } as never);

      expect(handleSubscriptionCreatedEventMock).toHaveBeenCalledWith(
        subscription,
      );
      expect(handleEventMock).not.toHaveBeenCalled();
      // Handled, so it must not fall through to the unhandled-type log.
      expect(infoSpy).not.toHaveBeenCalled();
    } finally {
      infoSpy.mockRestore();
    }
  });

  it("reports a failed created reconciliation and rethrows so Stripe retries", async () => {
    const failure = new Error("reconcile failed");
    handleSubscriptionCreatedEventMock.mockRejectedValue(failure);

    await expect(
      handleStripeAuthWebhookOnEvent({
        id: "evt_sub_created",
        type: "customer.subscription.created",
        data: { object: { id: "sub_123", customer: "cus_123" } },
      } as never),
    ).rejects.toBe(failure);

    expect(captureExceptionMock).toHaveBeenCalledWith(failure, {
      tags: {
        stripeEventType: "customer.subscription.created",
        stripeSubscriptionId: "sub_123",
      },
      extra: { customer: "cus_123", eventId: "evt_sub_created" },
    });
  });

  it("handles customer.subscription.deleted", async () => {
    const subscription = { id: "sub_123", customer: "cus_123" };

    await handleStripeAuthWebhookOnEvent({
      id: "evt_sub_deleted",
      type: "customer.subscription.deleted",
      data: { object: subscription },
    } as never);

    expect(handleSubscriptionDeletedEventMock).toHaveBeenCalledWith(
      subscription,
    );
    expect(handleEventMock).not.toHaveBeenCalled();
  });

  it("handles a deleted subscription that has no customer", async () => {
    const subscription = { id: "sub_123" };

    await handleStripeAuthWebhookOnEvent({
      id: "evt_sub_deleted",
      type: "customer.subscription.deleted",
      data: { object: subscription },
    } as never);

    expect(handleSubscriptionDeletedEventMock).toHaveBeenCalledWith(
      subscription,
    );
  });

  it("reports subscription delete handler failures to Sentry", async () => {
    const failure = new Error("delete failed");
    handleSubscriptionDeletedEventMock.mockRejectedValue(failure);

    await expect(
      handleStripeAuthWebhookOnEvent({
        id: "evt_sub_deleted",
        type: "customer.subscription.deleted",
        data: { object: { id: "sub_123", customer: "cus_123" } },
      } as never),
    ).rejects.toBe(failure);

    expect(captureExceptionMock).toHaveBeenCalledWith(failure, {
      tags: {
        stripeEventType: "customer.subscription.deleted",
        stripeSubscriptionId: "sub_123",
      },
      extra: {
        customer: "cus_123",
        eventId: "evt_sub_deleted",
        subscription: "sub_123",
      },
    });
  });
});
