import * as Sentry from "@sentry/node";
import { TaskX402PaymentStatus } from "@sokosumi/database";
import type { X402SignedPayment } from "@sokosumi/masumi/clients";
import { waitUntil } from "@vercel/functions";
import { badGateway, conflict, internalServerError } from "@/helpers/error";
import { notifyTaskStatusEvent } from "@/helpers/task-notifications";
import { publishTaskEventData } from "@/lib/ably/publish";
import { type MainnetScope, sharedTxAsNetworkDb } from "@/lib/db/network-scope";
import type { TaskX402PaymentSigned } from "@/schemas/x402-payment.schema";
import { buildStoredSignedResponse } from "@/services/task-x402-payment.replay";
import {
  type ChargedX402Demand,
  verifySignedX402,
} from "@/services/x402-signed-verify";

/**
 * The finalize concern of the coworker x402 pay flow (PR1-SPEC §3.6): what
 * happens to a PENDING record once the node answers 200.
 *
 * Split from the pay service by responsibility — the service owns the charge,
 * the node call and the refund doctrine; this module owns the single question
 * "is the thing the node handed back actually the thing that was paid for, and
 * can it settle?" — so that question has one home, its own tests, and room to
 * grow without pushing the service past the file-size ceiling.
 *
 * Every answer other than "yes" lands on {@link heldPendingSignOutcome}: the
 * record stays PENDING, the charge is held, and NOTHING is refunded inline.
 * The node signed; a header may exist. Refunding here is the one action that
 * cannot be taken back.
 */

/**
 * The 502 every unverifiable sign outcome lands on: the record stays PENDING,
 * its persisted sign-risk fence prevents an early operator refund, and the
 * same-key replay can re-run the sign. Deliberately identical to the
 * lost-in-transit answer — the coworker
 * cannot act differently on "we could not read it" than on "we never saw it",
 * and the distinction is an ops signal, which is why each caller pages first.
 */
export function heldPendingSignOutcome(): never {
  throw badGateway(
    "x402 sign outcome unknown: the payment node's signed result could not be verified against the charge. " +
      "The charge is held on a pending record; retry with the SAME idempotencyKey to re-run the sign.",
    { kind: "x402_pay_outcome_unknown" },
  );
}

/**
 * The page-then-hold pairing every unverifiable sign outcome in this module
 * must follow: capture the ops signal FIRST, then throw the held-PENDING 502
 * (see {@link heldPendingSignOutcome} for why the caller-facing answer is
 * deliberately uniform). One helper makes the pairing structural — a new
 * branch cannot hold the charge silently, which is the invisible-wedge state
 * where support only learns about a stuck PENDING charge when the coworker
 * asks. Callers needing `captureException` (a raw error object) or a
 * non-error level page manually and call {@link heldPendingSignOutcome}
 * directly.
 */
function pageAndHoldPending(
  message: string,
  errorType: string,
  extra: Record<string, unknown>,
): never {
  Sentry.captureMessage(message, {
    level: "error",
    tags: { error_type: errorType },
    extra,
  });
  heldPendingSignOutcome();
}

export async function finalizeVerifiedTaskX402Payment(
  scope: MainnetScope,
  paymentId: string,
  signed: X402SignedPayment,
  charged: ChargedX402Demand,
  taskId: string,
): Promise<TaskX402PaymentSigned> {
  const caip2Network = signed.caip2Network.toLowerCase();
  const asset = signed.asset.toLowerCase();

  // The header, tuple (L2), settleability (L2b), EIP-712 and replay-header
  // checks live in `verifySignedX402`. Every failure holds the record
  // PENDING: the node DID sign, so this must NEVER refund inline. Hold
  // PENDING — replayable with the same key, and reachable by the operator
  // only after its conservative sign-risk window expires — instead of
  // writing the terminal VERIFIED the refund path refuses.
  const verified = await verifySignedX402(signed, charged, "task_x402_payment");
  if (!verified.ok) {
    pageAndHoldPending(
      `${verified.message}; PENDING record held`,
      verified.errorType,
      { taskId, paymentId, ...verified.extra },
    );
  }
  const { authorization, replayHeader } = verified;

  const db = sharedTxAsNetworkDb(scope, scope.sharedDb) ?? scope.networkDb;
  let updated: { count: number };
  try {
    updated = await db.taskX402Payment.updateMany({
      where: { id: paymentId, status: TaskX402PaymentStatus.PENDING },
      data: {
        status: TaskX402PaymentStatus.VERIFIED,
        attemptId: signed.attemptId,
        xPaymentHeader: replayHeader.value,
        // The signed tuple — preferredNetwork/preferredAsset pinned it to the
        // verified pair, so this can only restate the demand.
        caip2Network,
        asset,
        // The CHARGED spelling, not the node's. The assert above compared the
        // two as BigInt, deliberately, because "0250000" is a legal node
        // spelling of "250000" — but `assertReplayMatchesStoredDemand` compares
        // this column as a STRING against the re-verified demand. Storing the
        // node's spelling therefore made the row unreachable by its own
        // idempotency key: a lost 200 replayed as 409 "use a new
        // idempotencyKey", and following that advice mints a SECOND debit for a
        // header that already exists.
        //
        // `charged.amount`, NOT a re-canonicalized `chargedAmount.toString()`:
        // `normalizeAmount` passes a 402's amount through verbatim, so a 402
        // that itself says "0250000" charged and created the row with that
        // spelling. Canonicalizing here would strand the key from the other
        // direction. The value is already on the row — this write restates it,
        // which is the point.
        amount: charged.amount,
        // `charged.payTo`, NOT `signed.payTo`: the PENDING insert stored the
        // canonical lowercase payTo from the verified demand, and the assert
        // above only proved the node's spelling matches case-insensitively.
        // Writing the node's casing here would de-canonicalize the column and
        // let attacker-influenced casing reach the admin UI and the coworker
        // response — the same one-layer-down dependency on downstream
        // `.toLowerCase()` guards that the 402 path already removed for payTo.
        payTo: charged.payTo,
        // The canonical lowercase payer the assert above just used, NOT the
        // node's casing. `@@unique([caip2Network, asset, payerAddress,
        // payloadNonce])` is a byte comparison — it mirrors the chain's promise
        // that one (payer, nonce) authorization settles exactly once — so an
        // EIP-55 checksummed spelling and its lowercase twin occupy different
        // index keys and BOTH insert: two credit debits behind one settleable
        // transfer. `caip2Network` and `asset` in this same write are already
        // folded; this was the odd one out.
        payerAddress: authorization.from,
        paymentPayloadHash: signed.paymentPayloadHash,
        payloadNonce: authorization.nonce,
        validBefore: authorization.validBefore,
        signRiskExpiresAt: authorization.validBefore,
        failureReason: null,
      },
    });
  } catch (error) {
    // The `data` above includes the bearer header. A
    // PrismaClientValidationError message renders the provided query
    // arguments — header included — so the raw error must never reach Sentry
    // from THIS catch unless it is a coded Prisma request error (those carry
    // only column names in `meta`; duck-typed on `code`, the same convention
    // as helpers/prisma.ts, because the generated namespace exposes no
    // runtime class here). Everything else — validation errors included — is
    // reduced to its name, mirroring the module policy that captures name
    // attemptId/nonce but never the header.
    const hasPrismaErrorCode =
      typeof error === "object" &&
      error !== null &&
      typeof (error as { code?: unknown }).code === "string";
    const safeError = hasPrismaErrorCode
      ? error
      : new Error(
          `x402 finalize persistence failed: ${
            error instanceof Error ? error.name : typeof error
          }`,
        );
    Sentry.captureException(safeError, {
      tags: { error_type: "task_x402_payment_finalize_persistence_failed" },
      extra: {
        taskId,
        paymentId,
        attemptId: signed.attemptId,
        payloadNonce: authorization.nonce,
      },
    });
    heldPendingSignOutcome();
  }
  if (updated.count !== 1) {
    // A concurrent replay of the same key may have finalized first; its
    // stored result is the answer. Anything else is a real inconsistency.
    const record = await db.taskX402Payment.findUnique({
      where: { id: paymentId },
    });
    if (record?.status === TaskX402PaymentStatus.VERIFIED) {
      if (record.attemptId !== signed.attemptId) {
        // The other half of the backstop below, and the same event: two node
        // signs happened for one record, so a live EIP-3009 authorization
        // exists that Soko signed and is about to discard. The lease is what
        // prevents this; reaching it means a lease expired under a stalled
        // holder. Money-safe — one header per record, always the stored one,
        // so the caller still gets a correct 200 — which is precisely why it
        // was invisible. Same shape as the sibling: attemptId and the nonce so
        // ops can find the orphan node-side, never the header itself.
        Sentry.captureMessage(
          "x402 payment signed twice; the later header is discarded",
          {
            level: "error",
            tags: { error_type: "task_x402_payment_signed_after_verify" },
            extra: {
              taskId,
              paymentId,
              storedAttemptId: record.attemptId,
              discardedAttemptId: signed.attemptId,
              discardedPayloadNonce: authorization.nonce,
              discardedValidBefore: authorization.validBefore.toISOString(),
            },
          },
        );
      }
      return buildStoredSignedResponse(record);
    }
    if (
      record?.status === TaskX402PaymentStatus.FAILED ||
      record?.status === TaskX402PaymentStatus.REFUNDED
    ) {
      // The worst state this flow can reach: the node DID sign, but another
      // request already refunded the charge and closed the row, so a live
      // EIP-3009 authorization exists that Soko signed and is now discarding.
      // The sign lease is what prevents the concurrent case; this is the
      // backstop for a lease that expired under a stalled holder, and it is
      // paged loudly rather than folded into a bare 500 — the header itself is
      // NOT logged (it is a bearer instrument), but attemptId and the
      // authorization nonce are, so ops can find it node-side.
      Sentry.captureMessage(
        "x402 payment signed after its record was closed; header discarded",
        {
          level: "error",
          tags: { error_type: "task_x402_payment_signed_after_close" },
          extra: {
            taskId,
            paymentId,
            status: record.status,
            attemptId: signed.attemptId,
            payloadNonce: authorization.nonce,
            validBefore: authorization.validBefore.toISOString(),
          },
        },
      );
      throw conflict(
        `This idempotencyKey was consumed by a ${record.status.toLowerCase()} x402 payment while this request was signing. ` +
          "Its charge was refunded; use a new idempotencyKey for a new payment intent.",
        { kind: "x402_payment_key_consumed" },
      );
    }
    Sentry.captureMessage(
      "x402 payment could not be finalized after a successful sign",
      {
        level: "error",
        tags: { error_type: "task_x402_payment_finalize_failed" },
        extra: {
          taskId,
          paymentId,
          status: record?.status ?? "missing",
          attemptId: signed.attemptId,
        },
      },
    );
    throw internalServerError(
      `x402 payment ${paymentId} could not be finalized (status ${record?.status ?? "missing"})`,
    );
  }
  return {
    paymentId,
    attemptId: signed.attemptId,
    paymentHeader: replayHeader,
    caip2Network,
    asset,
    // Same spelling that was stored, so a fresh 200 and the replay of that
    // same row cannot disagree about the amount — or the payTo — they report.
    amount: charged.amount,
    payTo: charged.payTo,
  };
}

export function schedulePostCommitFanout(
  taskId: string,
  taskOwnerId: string | null,
  outOfCreditsEventId?: string,
): void {
  if (taskOwnerId) {
    waitUntil(
      (async () => {
        try {
          await publishTaskEventData({
            userId: taskOwnerId,
            taskId,
            eventType: "task_event",
          });
        } catch (error) {
          Sentry.captureException(error, {
            tags: { error_type: "publish_task_event" },
            extra: { taskId, userId: taskOwnerId },
          });
        }
      })(),
    );
  }
  if (outOfCreditsEventId) {
    waitUntil(
      notifyTaskStatusEvent(taskId, outOfCreditsEventId, "OUT_OF_CREDITS"),
    );
  }
}
