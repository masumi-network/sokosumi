import type Stripe from "stripe";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { coreLogEvents } from "@/test/core-log";
import { inRequest } from "@/test/in-request";

const {
  captureExceptionMock,
  captureMessageMock,
  getCreditsTakenForPaymentMock,
  handlePaymentReturnedMock,
  handleCustomerCreatedEventMock,
  handleInvoicePaidEventMock,
  isDisputeWonMock,
} = vi.hoisted(() => ({
  captureExceptionMock: vi.fn(),
  captureMessageMock: vi.fn(),
  getCreditsTakenForPaymentMock: vi.fn(),
  handlePaymentReturnedMock: vi.fn(),
  handleCustomerCreatedEventMock: vi.fn(),
  handleInvoicePaidEventMock: vi.fn(),
  isDisputeWonMock: vi.fn(),
}));

vi.mock("@sentry/node", () => ({
  captureException: captureExceptionMock,
  captureMessage: captureMessageMock,
}));

vi.mock("@/clients/stripe.client", () => ({
  stripeClient: { isDisputeWon: isDisputeWonMock },
}));

vi.mock("@/services/stripe-invoice-credit.service", () => ({
  getCreditsTakenForPayment: getCreditsTakenForPaymentMock,
  handleInvoicePaidEvent: handleInvoicePaidEventMock,
  handlePaymentReturned: handlePaymentReturnedMock,
}));

vi.mock("@/services/stripe-customer-created.service", () => ({
  handleCustomerCreatedEvent: handleCustomerCreatedEventMock,
}));

async function getStripeWebhookService() {
  const module = await import("./stripe-webhook.service");
  return module.stripeWebhookService;
}

function createCustomerCreatedEvent(
  customer: Partial<Stripe.Customer> = {},
): Stripe.Event {
  return {
    id: "evt_created_123",
    type: "customer.created",
    data: {
      object: {
        id: "cus_new_123",
        email: "new@example.com",
        metadata: { customerType: "user", userId: "user_123" },
        ...customer,
      },
    },
  } as Stripe.Event;
}

function createInvoicePaidEvent(): Stripe.Event {
  return {
    id: "evt_inv_123",
    type: "invoice.paid",
    data: {
      object: {
        id: "in_123",
        customer: "cus_123",
      },
    },
  } as Stripe.Event;
}

function createReturnedEvent(
  type: "charge.refunded" | "charge.dispute.created" | "charge.dispute.closed",
  {
    intent = "pi_123",
    status,
  }: { intent?: string | null; status?: string } = {},
): Stripe.Event {
  return {
    id: "evt_returned_123",
    type,
    data: {
      object: {
        ...(type === "charge.refunded"
          ? { id: "ch_123", object: "charge" }
          : { id: "dp_123", object: "dispute", charge: "ch_123" }),
        created: 1_800_000_000,
        payment_intent: intent,
        status,
      },
    },
  } as Stripe.Event;
}

describe("stripeWebhookService.handleEvent", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    handleInvoicePaidEventMock.mockResolvedValue(undefined);
    handleCustomerCreatedEventMock.mockResolvedValue(undefined);
    isDisputeWonMock.mockResolvedValue(false);
    getCreditsTakenForPaymentMock.mockResolvedValue(0);
  });

  it("dispatches customer.created events to the customer-created handler", async () => {
    const service = await getStripeWebhookService();

    await service.handleEvent(createCustomerCreatedEvent());

    expect(handleCustomerCreatedEventMock).toHaveBeenCalledTimes(1);
    expect(handleCustomerCreatedEventMock).toHaveBeenCalledWith(
      expect.objectContaining({ id: "cus_new_123" }),
    );
  });

  it("reports to Sentry and rethrows when the customer.created handler fails", async () => {
    const failure = new Error("db down");
    handleCustomerCreatedEventMock.mockRejectedValue(failure);
    const service = await getStripeWebhookService();

    await expect(
      service.handleEvent(createCustomerCreatedEvent()),
    ).rejects.toThrow("db down");

    expect(captureExceptionMock).toHaveBeenCalledWith(
      failure,
      expect.objectContaining({
        tags: expect.objectContaining({
          stripeEventType: "customer.created",
          customerId: "cus_new_123",
        }),
        extra: { eventId: "evt_created_123", customer: "cus_new_123" },
      }),
    );
    expect(JSON.stringify(captureExceptionMock.mock.calls)).not.toContain(
      "new@example.com",
    );
  });

  it("dispatches invoice.paid events to the invoice credit handler", async () => {
    const service = await getStripeWebhookService();

    await service.handleEvent(createInvoicePaidEvent());

    expect(handleInvoicePaidEventMock).toHaveBeenCalledTimes(1);
    expect(handleInvoicePaidEventMock).toHaveBeenCalledWith(
      expect.objectContaining({ id: "in_123" }),
    );
  });

  it("reports to Sentry and rethrows when the invoice.paid handler fails", async () => {
    const failure = new Error("unknown customer");
    handleInvoicePaidEventMock.mockRejectedValue(failure);
    const service = await getStripeWebhookService();

    await expect(service.handleEvent(createInvoicePaidEvent())).rejects.toThrow(
      "unknown customer",
    );

    expect(captureExceptionMock).toHaveBeenCalledWith(
      failure,
      expect.objectContaining({
        tags: expect.objectContaining({
          stripeEventType: "invoice.paid",
          invoiceId: "in_123",
        }),
        extra: expect.objectContaining({
          eventId: "evt_inv_123",
          customer: "cus_123",
        }),
      }),
    );
  });

  it.each([
    ["charge.refunded", "pi_123"],
    ["charge.refunded", null],
    ["charge.dispute.created", "pi_123"],
    ["charge.dispute.created", null],
  ] as const)(
    "takes credits back on %s with payment intent %s",
    async (type, intent) => {
      const service = await getStripeWebhookService();

      await service.handleEvent(createReturnedEvent(type, { intent }));

      expect(handlePaymentReturnedMock).toHaveBeenCalledExactlyOnceWith({
        chargeId: "ch_123",
        paymentIntentId: intent,
      });
      expect(captureMessageMock).not.toHaveBeenCalled();
    },
  );

  it("takes nothing when a dispute's opening arrives after it was won", async () => {
    isDisputeWonMock.mockResolvedValue(true);
    const service = await getStripeWebhookService();

    await service.handleEvent(createReturnedEvent("charge.dispute.created"));

    expect(isDisputeWonMock).toHaveBeenCalledExactlyOnceWith("dp_123");
    expect(handlePaymentReturnedMock).not.toHaveBeenCalled();
  });

  it("reports to Sentry and rethrows when credits cannot be taken back", async () => {
    const failure = new Error("db down");
    handlePaymentReturnedMock.mockRejectedValueOnce(failure);
    const service = await getStripeWebhookService();

    await expect(
      service.handleEvent(createReturnedEvent("charge.refunded")),
    ).rejects.toThrow("db down");

    expect(captureExceptionMock).toHaveBeenCalledWith(failure, {
      tags: { stripeEventType: "charge.refunded" },
      extra: { eventId: "evt_returned_123", objectId: "ch_123" },
    });
  });

  const TOOK_SOME =
    "it took at most 1250 credits. A refund or another dispute may account for some of them: check the ledger before granting any again";
  const TOOK_NONE =
    "it took none of the credits granted. If the ledger shows no grant for the payment, it may have held one back: check before granting it by hand";

  it.each([
    ["won", 1250, TOOK_SOME],
    ["won", 0, TOOK_NONE],
    ["warning_closed", 0, TOOK_NONE],
  ])(
    "alerts when a dispute closes as %s after taking %i credits",
    async (status, credits, text) => {
      getCreditsTakenForPaymentMock.mockResolvedValue(credits);
      const service = await getStripeWebhookService();

      await service.handleEvent(
        createReturnedEvent("charge.dispute.closed", { status }),
      );

      expect(captureMessageMock).toHaveBeenCalledExactlyOnceWith(
        `A payment dispute was won: ${text}`,
        {
          level: "error",
          fingerprint: ["payment-dispute-won", "dp_123"],
          tags: { error_type: "payment_dispute_won", provider: "stripe" },
          extra: {
            creditsTakenAtMost: credits,
            disputeId: "dp_123",
            stripeChargeId: "ch_123",
          },
        },
      );
      expect(getCreditsTakenForPaymentMock).toHaveBeenCalledExactlyOnceWith(
        { chargeId: "ch_123", paymentIntentId: "pi_123" },
        new Date(1_800_000_000_000),
      );
      expect(handlePaymentReturnedMock).not.toHaveBeenCalled();
    },
  );

  it("stays quiet when a dispute is lost", async () => {
    const service = await getStripeWebhookService();

    await service.handleEvent(
      createReturnedEvent("charge.dispute.closed", { status: "lost" }),
    );

    expect(captureMessageMock).not.toHaveBeenCalled();
    expect(handlePaymentReturnedMock).not.toHaveBeenCalled();
  });

  it("ignores unhandled event types", async () => {
    const service = await getStripeWebhookService();

    await inRequest(() =>
      service.handleEvent({
        id: "evt_456",
        type: "charge.succeeded",
        data: { object: {} },
      } as Stripe.Event),
    );

    expect(handleInvoicePaidEventMock).not.toHaveBeenCalled();
    expect(handleCustomerCreatedEventMock).not.toHaveBeenCalled();
    // Routine, so a field on the webhook's request event.
    expect(coreLogEvents()).toEqual([
      expect.objectContaining({
        stripeWebhook: { unhandledEventType: "charge.succeeded" },
      }),
    ]);
  });
});
