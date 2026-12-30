import { createRoute, type z } from "@hono/zod-openapi";
import {
  ensurePurchasedSeatsSufficient,
  resolvePurchasedSeats,
} from "@sokosumi/database/helpers";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import Stripe from "stripe";

import { stripeClient } from "@/clients/stripe.client";
import { badRequest, conflict, paymentRequired } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import {
  isCancellationScheduled,
  releaseSeatReduction,
  resolveSubscriptionForSeatChange,
  retrieveStripeSeatSubscription,
  scheduleSeatReduction,
  storePurchasedSeats,
} from "@/helpers/organization-subscription-seats";
import { ok } from "@/helpers/response";
import { requireOrganizationPersonApproval } from "@/helpers/workspace-approval-web-path";
import prisma from "@/lib/db/prisma";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  organizationSubscriptionSeatsSchema,
  updateOrganizationSubscriptionSeatsSchema,
} from "@/schemas/subscription.schema";
import { syncLockService } from "@/services/sync-lock.service";
import { organizationParamsSchema } from "../../../params";

const route = createRoute({
  method: "put",
  path: "/{id}/subscription/seats",
  description:
    "Change the purchased seat count on an organization's active subscription. Only organization owners and admins may do this, from a browser session. For Stripe-backed subscriptions, adding seats is invoiced right away (`proration_behavior: always_invoice`) and cancels any pending reduction. Removing seats schedules the lower count for the next renewal without a refund: `seats` stays the same until then and `scheduledReduction` holds the new count. Sending the current count cancels a pending reduction. Local free subscriptions return the stored seat count without changing it. Purchased seats must be at least 1 and may be lower than the current assigned or member count. `expectedCurrentSeats` is the count the person saw when choosing `seats`: if the subscription no longer has it, nothing changes and the answer is 409. Without it, a Stripe-backed subscription only accepts a lower count: any other answers 400. One change runs at a time: another at the same moment, or a count that differs from Stripe's, also answers 409.",
  tags: ["Organizations"],
  request: {
    params: organizationParamsSchema,
    body: {
      content: {
        "application/json": {
          schema: updateOrganizationSubscriptionSeatsSchema,
        },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(
      organizationSubscriptionSeatsSchema,
      "The purchased seat count after the update",
      {
        data: {
          scheduledReduction: null,
          seats: 3,
        },
        meta: {
          timestamp: "2025-01-01T00:00:00.000Z",
          requestId: "550e8400-e29b-41d4-a716-446655440000",
        },
      },
    ),
    400: jsonErrorResponse(
      "Bad Request - No active subscription, invalid seat count, enterprise contract exclusivity, a reduction while the plan is ending or another change is scheduled, or `expectedCurrentSeats` missing from a request that does not lower the count",
    ),
    401: jsonErrorResponse("Unauthorized"),
    402: jsonErrorResponse(
      "Payment Required - Stripe could not collect the payment; the seat count is unchanged",
    ),
    403: jsonErrorResponse(
      "Forbidden - You must be an organization owner or admin in a browser session",
    ),
    404: jsonErrorResponse("Not Found - Organization not found"),
    409: jsonErrorResponse(
      "Conflict - Another seat change is running, or the count is no longer the expected one",
    ),
    500: jsonErrorResponse("Internal Server Error"),
  },
});

/**
 * Pushes the higher quantity to the first Stripe subscription item, invoicing
 * the proration immediately. Runs outside any Prisma transaction — Stripe
 * calls must never run inside an interactive transaction.
 *
 * `error_if_incomplete` makes Stripe answer 402 and leave the subscription
 * unchanged when it cannot collect the payment, so retrying is safe.
 */
async function addStripeSubscriptionSeats(
  stripeSubscriptionId: string,
  seatItemId: string,
  seats: number,
): Promise<void> {
  try {
    await stripeClient.updateSubscriptionItemQuantity(
      stripeSubscriptionId,
      seatItemId,
      seats,
    );
  } catch (error) {
    if (
      error instanceof Stripe.errors.StripeError &&
      error.statusCode === 402
    ) {
      throw paymentRequired(
        "The payment could not be collected. Update your payment method and try again.",
        { kind: CORE_API_ERROR_KINDS.SUBSCRIPTION_PAYMENT_FAILED },
      );
    }
    throw error;
  }
}

/** Longer than the Stripe client's 80 s timeout, so one call ends under it. */
const SEAT_CHANGE_LOCK_STALE_MS = 90_000;

function seatChangeConflict() {
  return conflict(
    "The seat count is changing or has just changed. Check it and try again.",
    { kind: CORE_API_ERROR_KINDS.CONCURRENCY_CONFLICT },
  );
}

/**
 * Runs one seat change per organization at a time, so each compares with the
 * count the one before it left (ADR 0063). `run` calls `keepLock` right before
 * each write: slow Stripe reads can outlast the lock, and then another change
 * may already own the seats.
 */
async function withSeatChangeLock<T>(
  organizationId: string,
  run: (keepLock: () => Promise<void>) => Promise<T>,
): Promise<T> {
  const lock = await syncLockService
    .acquireLock(`organization-seats:${organizationId}`, {
      staleAfterMs: SEAT_CHANGE_LOCK_STALE_MS,
    })
    .catch((error: unknown) => {
      if (error instanceof Error && error.message === "LOCK_IS_LOCKED") {
        throw seatChangeConflict();
      }
      throw error;
    });
  try {
    return await run(async () => {
      if (!(await syncLockService.renewLock(lock.key, lock.ownerToken))) {
        throw seatChangeConflict();
      }
    });
  } finally {
    await syncLockService.releaseLock(lock.key, lock.ownerToken);
  }
}

type SeatSubscription = Awaited<
  ReturnType<typeof resolveSubscriptionForSeatChange>
>["subscription"];

async function changeSeats(
  params: {
    expectedCurrentSeats: number | undefined;
    organizationId: string;
    seats: number;
    userId: string;
  },
  before: SeatSubscription,
  keepLock: () => Promise<void>,
): Promise<z.input<typeof organizationSubscriptionSeatsSchema>> {
  const { seats } = params;
  // Read again: another change or a renewal may have finished since the person
  // saw the count. The new count was chosen from that one, so it could now
  // mean a charge instead of a reduction.
  const { subscription } = await resolveSubscriptionForSeatChange(params);
  if (
    !subscription.stripeSubscriptionId ||
    subscription.id !== before.id ||
    subscription.stripeSubscriptionId !== before.stripeSubscriptionId ||
    resolvePurchasedSeats(subscription.seats) !==
      (params.expectedCurrentSeats ?? resolvePurchasedSeats(before.seats))
  ) {
    throw seatChangeConflict();
  }

  const { seatItem, stripeSubscription } = await retrieveStripeSeatSubscription(
    subscription.stripeSubscriptionId,
  );
  const currentSeats = resolvePurchasedSeats(seatItem.quantity);

  // The row lags behind Stripe until a webhook arrives. The caller chose the
  // new count from the row, so a different one could charge or remove seats
  // they did not mean to, or cancel a reduction they have not seen.
  if (currentSeats !== resolvePurchasedSeats(subscription.seats)) {
    await keepLock();
    await storePurchasedSeats(subscription.id, currentSeats);
    throw seatChangeConflict();
  }

  // Without the seen count this may be a reduction chosen before a renewal.
  if (params.expectedCurrentSeats === undefined && seats >= currentSeats) {
    throw badRequest("Reload this page, then change the seats again.", {
      kind: CORE_API_ERROR_KINDS.SUBSCRIPTION_CHANGE_NOT_ALLOWED,
    });
  }

  if (seats < currentSeats) {
    if (isCancellationScheduled(stripeSubscription)) {
      throw badRequest(
        "This plan is ending, and its seats end with it. Seats can be removed after resuming the plan.",
        { kind: CORE_API_ERROR_KINDS.SUBSCRIPTION_CHANGE_NOT_ALLOWED },
      );
    }

    const { reduction, scheduleId } = await scheduleSeatReduction(
      stripeSubscription,
      seats,
      keepLock,
    );
    await keepLock();
    await prisma.subscription.update({
      where: { id: subscription.id },
      data: { stripeScheduleId: scheduleId },
    });

    return { scheduledReduction: reduction, seats: currentSeats };
  }

  if (seats > currentSeats) {
    await keepLock();
    await addStripeSubscriptionSeats(
      subscription.stripeSubscriptionId,
      seatItem.id,
      seats,
    );
    // Not retried: the webhook for this quantity change writes the same seat
    // count, and a repeated request finds it at Stripe and charges nothing.
    await keepLock();
    await storePurchasedSeats(subscription.id, seats);
  }

  // After the charge, so a declined card leaves the pending reduction alone.
  if (await releaseSeatReduction(stripeSubscription, keepLock)) {
    await keepLock();
    await prisma.subscription.update({
      where: { id: subscription.id },
      data: { stripeScheduleId: null },
    });
  }

  return { scheduledReduction: null, seats };
}

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { id } = c.req.valid("param");
    const { userId } = await requireOrganizationPersonApproval(
      c.var.authContext,
      id,
    );
    const { expectedCurrentSeats, seats } = c.req.valid("json");

    const { subscription } = await resolveSubscriptionForSeatChange({
      organizationId: id,
      userId,
    });

    try {
      ensurePurchasedSeatsSufficient(seats);
    } catch (error) {
      throw badRequest(
        error instanceof Error
          ? error.message
          : "Purchased seats must be an integer of at least 1",
      );
    }

    if (!subscription.stripeSubscriptionId) {
      return ok(
        c,
        organizationSubscriptionSeatsSchema.parse({
          scheduledReduction: null,
          seats: resolvePurchasedSeats(subscription.seats),
        }),
      );
    }

    const changed = await withSeatChangeLock(id, (keepLock) =>
      changeSeats(
        { expectedCurrentSeats, organizationId: id, seats, userId },
        subscription,
        keepLock,
      ),
    );
    return ok(c, organizationSubscriptionSeatsSchema.parse(changed));
  });
}
