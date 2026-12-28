import { z } from "@hono/zod-openapi";
import * as Sentry from "@sentry/node";
import { type Prisma, TaskPaymentClaimStatus } from "@sokosumi/database";
import type { MasumiTaskPurchaseInput } from "@sokosumi/masumi/clients";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { createError } from "evlog";
import { v4 as uuidv4, v7 as uuidv7 } from "uuid";

import { masumiClients } from "@/clients/masumi";
import { COMPENSATED_SPEND_CONSUMPTIONS_SELECT } from "@/helpers/compensating-refund";
import { conflict } from "@/helpers/error";
import { masumiPaymentWritesAllowed } from "@/helpers/mainnet-masumi-payment";
import { networkStamp, readPreprodControl } from "@/helpers/preprod-control";
import { chargesCredits } from "@/lib/credits/policy";
import { refund } from "@/lib/credits/refund";
import {
  assertMainnetScope,
  type NetworkDb,
  type NetworkScope,
  networkUsesSharedSchema,
} from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { createCoreLogger, emitCoreWarning } from "@/lib/evlog";
import { mainnetPaymentRefusal } from "@/lib/masumi-payment-runtime";
import type { Network } from "@/lib/network";
import { DetachedNetworkRefusal } from "@/lib/soko-bot/detached-network-refusal";
import { isNetworkSyncRefusal } from "@/services/network-sync-lease";

const MAX_FAILURE_REASON_LENGTH = 2_000;
const PROCESSING_LEASE_MS = 2 * 60 * 1_000;
const REQUEST_TIMEOUT_MS = 20_000;
const RETRY_BASE_MS = 30_000;
const RETRY_MAX_MS = 30 * 60 * 1_000;
const SYNC_BATCH_SIZE = 10;
export const TASK_PAYMENT_CLAIM_REVIEW_ATTEMPTS = 8;

const taskPurchasePayloadSchema = z.object({
  blockchainIdentifier: z.string(),
  agentIdentifier: z.string(),
  sellerVkey: z.string(),
  submitResultTime: z.string(),
  payByTime: z.string(),
  unlockTime: z.string(),
  externalDisputeUnlockTime: z.string(),
  inputHash: z.string(),
  Amounts: z.array(z.object({ amount: z.string(), unit: z.string() })),
  identifierFromPurchaser: z.string(),
  metadata: z.string().optional(),
  paymentSourceType: z.enum(["Web3CardanoV1", "Web3CardanoV2"]).optional(),
  smartContractAddress: z.string().optional(),
  supportedPaymentSourceIndex: z.number().int().optional(),
});

interface CreateTaskPaymentClaimInput {
  /** The Network of the payment: the claim is written in its schema. */
  scope: NetworkScope;
  blockchainIdentifier: string;
  purchasePayload: MasumiTaskPurchaseInput;
  taskEventId: string;
  transactionId: string;
  /** Catalog Agent resolved during pre-debit Masumi verification. */
  agentId?: string | null;
  /** The open shared-side transaction of the debit and the event. */
  tx: Prisma.TransactionClient;
}

/**
 * The client of a Network's claims: on today's layout `origin/main`'s default
 * client, whose tables are Mainnet's; on the split layout the Network's own.
 */
function claimDb(scope: NetworkScope): NetworkDb {
  return networkUsesSharedSchema()
    ? // biome-ignore lint/plugin/no-double-cast: Existing double cast; repo-conventions.test.mjs keeps the count from growing.
      (prisma as unknown as NetworkDb)
    : scope.networkDb;
}

/**
 * The `network` a claim stores on either layout: the scope's own Network.
 * Never the deployment's `NETWORK`: on the one deployment it says
 * nothing about the request's Network, and it defaults to "Preprod".
 */
const CLAIM_NETWORK = {
  mainnet: "Mainnet",
  preprod: "Preprod",
} as const satisfies Record<Network, "Preprod" | "Mainnet">;

/**
 * What a Preprod claim's writes take first: the Preprod generation the
 * claim's payment was admitted at, and the stamp that checks it inside a
 * write's own transaction. Admitted once, the claim runs to the end: a pause
 * stops new charges only. The stamp throws a refusal `isNetworkSyncRefusal`
 * knows (switched off, unreadable, another generation; for a cron also a
 * lost lease), and the write is not made. The request hands in
 * `preprodClaimFence`; a cron can hand in its `context.lease.stamp`.
 */
export interface PreprodClaimFence {
  generation: number;
  stamp: (tx: NetworkDb) => Promise<unknown>;
}

/**
 * The fence of a claim admitted at a Preprod generation: `networkStamp` with
 * it, as an admitted claim's write, so a pause passes.
 */
export function preprodClaimFence(generation: number): PreprodClaimFence {
  return {
    generation,
    stamp: (tx) =>
      networkStamp(
        {
          network: "preprod",
          expectedPreprodGeneration: generation,
          admittedClaim: true,
        },
        tx,
      ),
  };
}

/** A Preprod claim write its fence refused: nothing of it was written. */
class ClaimFenceRefusal extends Error {
  constructor(
    readonly refusal: unknown,
    readonly purchaseId?: string,
  ) {
    super("The Preprod fence refused a Task payment claim write", {
      cause: refusal,
    });
  }
}

/**
 * Runs a claim write. Without a fence: on Mainnet's client, statement by
 * statement as `origin/main` does, and a Preprod scope throws before anything
 * runs. With a fence: one transaction on the Network's client whose first
 * statements are the fence, so a refused write writes nothing.
 */
async function claimWrite<T>(
  scope: NetworkScope,
  fence: PreprodClaimFence | undefined,
  work: (db: NetworkDb) => Promise<T>,
  purchaseId?: string,
): Promise<T> {
  if (!fence) {
    assertMainnetScope(scope);
    return work(claimDb(scope));
  }
  return fenced(
    scope,
    () =>
      scope.netTransaction(async (tx) => {
        await fence.stamp(tx);
        return work(tx);
      }, "Preprod changed during a Task payment claim's write"),
    purchaseId,
  );
}

async function fenced<T>(
  scope: NetworkScope,
  write: () => Promise<T>,
  purchaseId?: string,
): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (isNetworkSyncRefusal(error, scope.network))
      throw new ClaimFenceRefusal(error, purchaseId);
    throw error;
  }
}

/** Whether a Network's claim writes take a generation fence: Preprod's only. */
const GENERATION_FENCED = {
  mainnet: false,
  preprod: true,
} as const satisfies Record<Network, boolean>;

/**
 * The fence of an operator's action on a claim. Mainnet: none, and nothing is
 * read. Preprod: the generation read once at the start of the request, as an
 * admitted claim's, so a pause passes and a raise or an unreadable control
 * refuses each write. Unreadable now is the retryable 503: read as strictly
 * as the claim's own fence reads it, so a pause row the switch did not write
 * refuses here, even when it is repaired before the first write.
 */
async function operatorFence(
  scope: NetworkScope,
): Promise<PreprodClaimFence | undefined> {
  // A refusing scope throws its own refusal on this read.
  if (!GENERATION_FENCED[scope.network]) return undefined;
  const control = await readPreprodControl(prisma, { admittedClaim: true });
  if (control.state === "unavailable") {
    throw new DetachedNetworkRefusal(
      CORE_API_ERROR_KINDS.PREPROD_CONTROL_UNAVAILABLE,
    );
  }
  return preprodClaimFence(control.generation);
}

/**
 * Runs an operator's action. A write its fence refused wrote nothing: the
 * request answers with the fence's own refusal (409 for another generation,
 * 503 while unreadable); a lease already taken runs out by itself. Under a
 * fence, a final transition another action won is a 409 too, never a close.
 */
async function asOperator<T>(
  fence: PreprodClaimFence | undefined,
  action: () => Promise<T>,
): Promise<T> {
  try {
    return await action();
  } catch (error) {
    if (error instanceof ClaimFenceRefusal) throw error.refusal;
    if (fence && error instanceof ClaimTransitionLost) throw transitionLost();
    throw error;
  }
}

/** The claim changed under an operator's action: it did not close it. */
const transitionLost = () =>
  conflict(
    "Task payment claim was changed by another action; this request did not close it",
  );

/**
 * A claim's final transition found the claim no longer under the caller's
 * lease. Thrown under a fence only; without one, `origin/main`'s plain Error.
 */
class ClaimTransitionLost extends Error {}

const leaseLost = (fence: PreprodClaimFence | undefined, message: string) =>
  fence ? new ClaimTransitionLost(message) : new Error(message);

/**
 * An operator's close says whether credits came back: a Preprod claim took
 * none, so its close restores none (decision 3 of 2026-11-28). A Preprod
 * close that finds the claim already closed by another action closed
 * nothing: the request did not close it.
 */
function operatorResult(
  scope: NetworkScope,
  result: TaskPaymentClaimProcessResult,
): TaskPaymentClaimProcessResult {
  if (result.status !== "refunded" || chargesCredits(scope.network))
    return result;
  // Without credits a close of this request's own lease restores nothing and
  // still answers true; false is a claim another action already closed.
  if (!result.compensated) throw transitionLost();
  return { ...result, compensated: false };
}

/**
 * The record of a Preprod claim write its fence refused. The claim keeps its
 * stored payload, PENDING, and its lease runs out by itself: once Preprod's
 * state reads again at that generation, recovery looks the purchase up before
 * it buys. After a raised generation the wipe has removed the claim, and this
 * event is the record.
 */
function recordFenceRefusal(
  fence: PreprodClaimFence,
  claimId: string,
  refusal: ClaimFenceRefusal,
  purchasePayload?: Prisma.JsonValue,
) {
  const reference = z
    .object({ blockchainIdentifier: z.string() })
    .safeParse(purchasePayload).data?.blockchainIdentifier;
  const reason =
    refusal.refusal instanceof DetachedNetworkRefusal
      ? refusal.refusal.kind
      : "sync_lease_lost";
  emitCoreWarning(
    { operation: "task_payment_claim_fence", claimId },
    {
      message: "Left a Preprod Task payment claim unchanged",
      why: "Preprod was switched off, unreadable or at another generation when the claim was to be written",
      fix: "Nothing to do while Preprod's state cannot be read: the claim stays pending and is looked up again once it reads at the same generation. After a raised generation, a purchase in details.purchaseId has no claim left.",
      details: {
        blockchainIdentifier: reference,
        purchaseId: refusal.purchaseId,
        preprodGeneration: fence.generation,
        reason,
      },
    },
  );
}

interface ProcessTaskPaymentClaimOptions {
  abortSignal?: AbortSignal;
  /** Required on Preprod: what each write of the claim takes first. */
  fence?: PreprodClaimFence;
}

interface SyncPendingTaskPaymentClaimsOptions {
  abortSignal?: AbortSignal;
  shouldContinue?: () => boolean;
  /** Required on Preprod: what each write of a claim takes first. */
  fence?: PreprodClaimFence;
}

export type TaskPaymentClaimProcessResult =
  | { status: "purchased"; purchaseId: string }
  | { status: "refunded"; reason: string; compensated: boolean }
  | { status: "retry_scheduled"; reason: string }
  | { status: "review_required"; reason: string }
  | { status: "skipped" };

function getRequestSignal(parent?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  return parent ? AbortSignal.any([parent, timeout]) : timeout;
}

function getRetryAt(attemptCount: number): Date {
  const delayMs = Math.min(
    RETRY_BASE_MS * 2 ** Math.max(0, attemptCount - 1),
    RETRY_MAX_MS,
  );
  return new Date(Date.now() + delayMs);
}

export function parsePurchasePayload(
  value: Prisma.JsonValue,
): MasumiTaskPurchaseInput {
  return taskPurchasePayloadSchema.parse(value);
}

function serializePurchasePayload(
  input: MasumiTaskPurchaseInput,
): Prisma.InputJsonObject {
  return {
    blockchainIdentifier: input.blockchainIdentifier,
    agentIdentifier: input.agentIdentifier,
    sellerVkey: input.sellerVkey,
    submitResultTime: input.submitResultTime,
    payByTime: input.payByTime,
    unlockTime: input.unlockTime,
    externalDisputeUnlockTime: input.externalDisputeUnlockTime,
    inputHash: input.inputHash,
    Amounts: input.Amounts.map((amount) => ({ ...amount })),
    identifierFromPurchaser: input.identifierFromPurchaser,
    ...(input.metadata !== undefined ? { metadata: input.metadata } : {}),
    ...(input.paymentSourceType !== undefined
      ? { paymentSourceType: input.paymentSourceType }
      : {}),
    ...(input.smartContractAddress !== undefined
      ? { smartContractAddress: input.smartContractAddress }
      : {}),
    ...(input.supportedPaymentSourceIndex !== undefined
      ? { supportedPaymentSourceIndex: input.supportedPaymentSourceIndex }
      : {}),
  };
}

/**
 * Claims one seller-provided blockchain identifier in the same transaction as
 * the task credit debit. Network-scoped uniqueness blocks sequential and
 * concurrent request replays before either transaction can commit twice.
 */
export async function createTaskPaymentClaim(
  input: CreateTaskPaymentClaimInput,
): Promise<string> {
  const { scope, tx } = input;
  const agentId = input.agentId ?? null;
  if (networkUsesSharedSchema()) {
    const claim = await tx.taskPaymentClaim.create({
      data: {
        network: CLAIM_NETWORK[scope.network],
        blockchainIdentifier: input.blockchainIdentifier,
        purchasePayload: serializePurchasePayload(input.purchasePayload),
        taskEventId: input.taskEventId,
        transactionId: input.transactionId,
        agentId,
      },
      select: { id: true },
    });
    return claim.id;
  }
  // The split layout: the claim goes to its Network's schema in the same
  // transaction as the debit and the event. A reference already claimed there
  // writes nothing and is the same 409 as the unique key's on today's layout.
  const id = uuidv7();
  const now = new Date();
  const rows = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO ${scope.networkTable("task_payment_claim")}
      (id, "createdAt", "updatedAt", "network", "blockchainIdentifier",
       "purchasePayload", "nextAttemptAt", "taskEventId", "transactionId", "agentId")
    VALUES (${id}, ${now}, ${now}, ${CLAIM_NETWORK[scope.network]},
      ${input.blockchainIdentifier},
      ${JSON.stringify(serializePurchasePayload(input.purchasePayload))}::jsonb,
      ${now}, ${input.taskEventId}, ${input.transactionId}, ${agentId})
    ON CONFLICT ("network", "blockchainIdentifier") DO NOTHING
    RETURNING id`;
  const claimed = rows[0];
  if (!claimed) {
    throw conflict(
      "A task payment with this blockchainIdentifier already exists",
    );
  }
  return claimed.id;
}

export async function markTaskPaymentClaimPurchased(
  scope: NetworkScope,
  claimId: string,
  externalPurchaseId: string,
  processingToken?: string,
  fence?: PreprodClaimFence,
): Promise<void> {
  const updated = await claimWrite(
    scope,
    fence,
    (db) =>
      db.taskPaymentClaim.updateMany({
        where: {
          id: claimId,
          status: TaskPaymentClaimStatus.PENDING,
          ...(processingToken ? { processingToken } : {}),
        },
        data: {
          status: TaskPaymentClaimStatus.PURCHASED,
          externalPurchaseId,
          failureReason: null,
          processingStartedAt: null,
          processingToken: null,
        },
      }),
    externalPurchaseId,
  );
  if (updated.count !== 1) {
    throw leaseLost(
      fence,
      `Task payment claim ${claimId} is no longer pending`,
    );
  }
}

/**
 * Restores a permanently failed task payment's full debit as a non-expiring
 * refund bucket. Claim status and refund transaction commit atomically;
 * repeated calls are no-ops after the first refund. A Preprod claim took no
 * credits: it closes under its fence with its quote and reason kept, and
 * restores nothing.
 */
export async function refundFailedTaskPaymentClaim(
  scope: NetworkScope,
  claimId: string,
  failureReason: string,
  processingToken?: string,
  fence?: PreprodClaimFence,
): Promise<boolean> {
  // Without a fence only Mainnet's scope: a Preprod scope throws here, before
  // anything is read or written.
  if (!fence) assertMainnetScope(scope);
  const inTransaction = <T>(
    work: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> =>
    fence
      ? // Preprod: the fence first, in the same transaction.
        fenced(scope, () =>
          scope.netTransactionOnce(
            async (tx) => {
              await fence.stamp(tx);
              // biome-ignore lint/plugin/no-double-cast: Existing double cast; repo-conventions.test.mjs keeps the count from growing.
              return work(tx as unknown as Prisma.TransactionClient);
            },
            { timeout: 5_000 },
          ),
        )
      : networkUsesSharedSchema()
        ? prisma.$transaction(work)
        : // The claim, its debit and its consumptions are all the Network's.
          // One attempt with Prisma's default timeout, as on today's layout.
          scope.netTransactionOnce(
            // biome-ignore lint/plugin/no-double-cast: Existing double cast; repo-conventions.test.mjs keeps the count from growing.
            (tx) => work(tx as unknown as Prisma.TransactionClient),
            { timeout: 5_000 },
          );
  return await inTransaction(async (tx) => {
    const claimed = await tx.taskPaymentClaim.updateMany({
      where: {
        id: claimId,
        status: TaskPaymentClaimStatus.PENDING,
        ...(processingToken ? { processingToken } : {}),
      },
      data: {
        status: TaskPaymentClaimStatus.REFUNDED,
        failureReason: failureReason.slice(0, MAX_FAILURE_REASON_LENGTH),
        processingStartedAt: null,
        processingToken: null,
      },
    });

    const claim = await tx.taskPaymentClaim.findUnique({
      where: { id: claimId },
      select: {
        id: true,
        status: true,
        transaction: {
          select: {
            amount: true,
            userId: true,
            organizationId: true,
            coworkerId: true,
            workspaceId: true,
            taskId: true,
            ...COMPENSATED_SPEND_CONSUMPTIONS_SELECT,
          },
        },
      },
    });
    if (!claim) {
      throw new Error(`Task payment claim ${claimId} not found`);
    }
    if (
      claimed.count === 0 &&
      claim.status === TaskPaymentClaimStatus.REFUNDED
    ) {
      return false;
    }
    if (claimed.count === 0) {
      if (claim.status === TaskPaymentClaimStatus.PURCHASED) {
        throw leaseLost(
          fence,
          `Task payment claim ${claimId} is already purchased`,
        );
      }
      throw leaseLost(
        fence,
        `Task payment claim ${claimId} could not be refunded (status ${claim.status}; lease no longer owned)`,
      );
    }

    const refundAmount = claim.transaction.amount * -1n;
    if (refundAmount <= 0n) {
      throw new Error(`Task payment claim ${claimId} has no debit to refund`);
    }

    const refundId = await refund({
      scope,
      tx,
      charge: claim.transaction,
      referenceId: `task-payment:${claim.id}`,
      record: `Task payment claim ${claimId}`,
    });
    // A Preprod payment took no credits: it closes with its quoted price and
    // its reason, no refund row and no link (decision 3 of 2026-11-28).
    if (refundId === null) return true;
    await tx.taskPaymentClaim.update({
      where: { id: claim.id },
      data: { refundTransaction: { connect: { id: refundId } } },
    });
    return true;
  });
}

export interface ReviewedTaskPaymentClaimActionInput {
  claimId: string;
  operatorId: string;
  reason: string;
}

/**
 * Durable, append-only record of an operator decision on a claim.
 *
 * These endpoints move money (`resolve` can refund) or reset recovery state
 * (`retry` clears `failureReason`), so attribution cannot live in a mutable
 * column. Written before the action for `resolve` and after a successful
 * `retry`, so a crash mid-action still leaves the intent recorded.
 */
async function recordTaskPaymentClaimAction(
  scope: NetworkScope,
  fence: PreprodClaimFence | undefined,
  entry: TaskPaymentClaimActionEntry,
  processingToken: string,
): Promise<boolean> {
  return await claimWrite(scope, fence, async (db) => {
    // Under a fence the row is written only while the lease is still this
    // action's: the pending claim is locked with the token it owns, so an
    // action whose lease ran out and was taken over records nothing.
    if (fence) {
      const owned = await db.$queryRaw<unknown[]>`
        SELECT 1 FROM ${scope.networkTable("task_payment_claim")}
        WHERE id = ${entry.claimId}
          AND status::text = 'PENDING'
          AND "processingToken" = ${processingToken}
        FOR UPDATE`;
      if (owned.length === 0) return false;
    }
    await insertTaskPaymentClaimAction(db, entry);
    return true;
  });
}

interface TaskPaymentClaimActionEntry {
  claimId: string;
  action: "resolve" | "retry" | "refund";
  operatorId: string;
  reason: string;
}

async function insertTaskPaymentClaimAction(
  db: NetworkDb,
  entry: TaskPaymentClaimActionEntry,
): Promise<void> {
  await db.taskPaymentClaimAction.create({
    data: {
      claimId: entry.claimId,
      action: entry.action,
      operatorId: entry.operatorId,
      reason: entry.reason.slice(0, MAX_FAILURE_REASON_LENGTH),
    },
  });
}

interface AcquireTaskPaymentClaimOptions {
  ignoreSchedule?: boolean;
  requireReview?: boolean;
  /**
   * Takes nothing when this decision repeats the claim's last one and the
   * claim has not been leased since (it ended held for review).
   */
  unlessRepeating?: TaskPaymentClaimActionEntry;
}

/**
 * Takes the claim's lease. On Preprod the fence comes first in the same
 * transaction: it takes the lease only while the switch is on, the control
 * reads, and the generation equals the claim's. A pause at that generation
 * still lets it through. Otherwise nothing is taken, so the node is not called.
 */
async function acquireTaskPaymentClaim(
  scope: NetworkScope,
  claimId: string,
  options: AcquireTaskPaymentClaimOptions = {},
  fence?: PreprodClaimFence,
) {
  const now = new Date();
  const processingToken = uuidv4();
  const leaseExpiredAt = new Date(now.getTime() - PROCESSING_LEASE_MS);
  return await claimWrite(scope, fence, async (db) => {
    if (
      options.unlessRepeating &&
      (await repeatsLastDecision(db, options.unlessRepeating))
    ) {
      return null;
    }
    const acquired = await db.taskPaymentClaim.updateMany({
      where: {
        id: claimId,
        network: CLAIM_NETWORK[scope.network],
        status: TaskPaymentClaimStatus.PENDING,
        ...(options.ignoreSchedule ? {} : { nextAttemptAt: { lte: now } }),
        ...(options.requireReview
          ? { reviewRequiredAt: { not: null } }
          : { reviewRequiredAt: null }),
        OR: [
          { processingStartedAt: null },
          { processingStartedAt: { lt: leaseExpiredAt } },
        ],
      },
      data: {
        processingToken,
        processingStartedAt: now,
        lastAttemptAt: now,
        attemptCount: { increment: 1 },
      },
    });
    if (acquired.count !== 1) {
      return null;
    }

    return await db.taskPaymentClaim.findFirst({
      where: { id: claimId, processingToken },
      select: {
        id: true,
        attemptCount: true,
        purchasePayload: true,
        processingToken: true,
        reviewRequiredAt: true,
      },
    });
  });
}

/**
 * Whether an operator's decision is the claim's last one again: the same
 * action, operator and reason, with the claim's lease free since that action
 * ended. A changed reason is a new decision; a lease still set means the last
 * action did not reach its ending, and may be repeated.
 */
async function repeatsLastDecision(
  db: NetworkDb,
  entry: TaskPaymentClaimActionEntry,
): Promise<boolean> {
  const last = await db.taskPaymentClaimAction.findFirst({
    where: { claimId: entry.claimId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { action: true, operatorId: true, reason: true },
  });
  if (
    last?.action !== entry.action ||
    last.operatorId !== entry.operatorId ||
    last.reason !== entry.reason.slice(0, MAX_FAILURE_REASON_LENGTH)
  ) {
    return false;
  }
  const released = await db.taskPaymentClaim.count({
    where: {
      id: entry.claimId,
      processingToken: null,
      processingStartedAt: null,
    },
  });
  return released === 1;
}

async function scheduleTaskPaymentClaimRetry(
  scope: NetworkScope,
  claimId: string,
  processingToken: string,
  attemptCount: number,
  reviewRequiredAt: Date | null,
  reason: string,
  requireReview: boolean = false,
  fence?: PreprodClaimFence,
): Promise<boolean> {
  const now = new Date();
  const shouldRequireReview =
    requireReview ||
    reviewRequiredAt !== null ||
    attemptCount >= TASK_PAYMENT_CLAIM_REVIEW_ATTEMPTS;
  const newlyRequiresReview = shouldRequireReview && reviewRequiredAt === null;
  const released = await claimWrite(scope, fence, (db) =>
    db.taskPaymentClaim.updateMany({
      where: {
        id: claimId,
        status: TaskPaymentClaimStatus.PENDING,
        processingToken,
      },
      data: {
        failureReason: reason.slice(0, MAX_FAILURE_REASON_LENGTH),
        nextAttemptAt: getRetryAt(attemptCount),
        processingStartedAt: null,
        processingToken: null,
        ...(newlyRequiresReview ? { reviewRequiredAt: now } : {}),
      },
    }),
  );
  if (released.count !== 1) {
    throw leaseLost(
      fence,
      `Task payment claim ${claimId} lease is no longer owned`,
    );
  }
  if (newlyRequiresReview) {
    Sentry.captureMessage("Task payment claim requires review", {
      level: "error",
      tags: { error_type: "task_payment_claim_review_required" },
      extra: {
        claimId,
        attemptCount,
        reason: reason.slice(0, MAX_FAILURE_REASON_LENGTH),
      },
    });
  }
  return shouldRequireReview;
}

async function finalizePermanentFailure(
  scope: NetworkScope,
  claimId: string,
  processingToken: string,
  reason: string,
  fence?: PreprodClaimFence,
): Promise<TaskPaymentClaimProcessResult> {
  const compensated = await refundFailedTaskPaymentClaim(
    scope,
    claimId,
    reason,
    processingToken,
    fence,
  );
  return { status: "refunded", reason, compensated };
}

async function finalizeAmbiguousFailure(
  scope: NetworkScope,
  claim: {
    id: string;
    attemptCount: number;
    reviewRequiredAt: Date | null;
  },
  processingToken: string,
  reason: string,
  requireReview: boolean = false,
  fence?: PreprodClaimFence,
): Promise<TaskPaymentClaimProcessResult> {
  const requiresReview = await scheduleTaskPaymentClaimRetry(
    scope,
    claim.id,
    processingToken,
    claim.attemptCount,
    claim.reviewRequiredAt,
    reason,
    requireReview,
    fence,
  );
  return {
    status: requiresReview ? "review_required" : "retry_scheduled",
    reason,
  };
}

function canProcessTaskPaymentClaims(scope: NetworkScope) {
  if (masumiPaymentWritesAllowed(scope)) return true;
  mainnetPaymentRefusal();
  return false;
}

/**
 * Processes one durable task-payment outbox row. Retries resolve first so a
 * runtime crash after the remote POST cannot create or refund a live purchase.
 */
export async function processTaskPaymentClaim(
  scope: NetworkScope,
  claimId: string,
  options: ProcessTaskPaymentClaimOptions = {},
): Promise<TaskPaymentClaimProcessResult> {
  if (!canProcessTaskPaymentClaims(scope)) return { status: "skipped" };
  const { fence } = options;
  let claim: Awaited<ReturnType<typeof acquireTaskPaymentClaim>>;
  try {
    claim = await acquireTaskPaymentClaim(scope, claimId, {}, fence);
  } catch (error) {
    if (!(fence && error instanceof ClaimFenceRefusal)) throw error;
    recordFenceRefusal(fence, claimId, error);
    return { status: "skipped" };
  }
  if (!claim) {
    return { status: "skipped" };
  }
  const processingToken = claim.processingToken;
  if (!processingToken) {
    throw new Error(`Task payment claim ${claim.id} has no processing token`);
  }

  try {
    return await runAcquiredTaskPaymentClaim(
      scope,
      claim,
      processingToken,
      options,
    );
  } catch (error) {
    // Preprod: a write after the node's reply that its fence refused wrote
    // nothing; the claim stays as it was, under a lease that runs out.
    if (fence && error instanceof ClaimFenceRefusal) {
      recordFenceRefusal(fence, claim.id, error, claim.purchasePayload);
      return { status: "skipped" };
    }
    // The throw skipped scheduleTaskPaymentClaimRetry, so nothing has backed
    // this row off or made it visible to an operator. Do both here, under the
    // token we still own, then let the caller report the failure.
    await escalateUnprocessableTaskPaymentClaim(
      scope,
      claim.id,
      processingToken,
      error instanceof Error ? error.message : String(error),
      fence,
      claim.purchasePayload,
    );
    throw error;
  }
}

async function runAcquiredTaskPaymentClaim(
  scope: NetworkScope,
  claim: NonNullable<Awaited<ReturnType<typeof acquireTaskPaymentClaim>>>,
  processingToken: string,
  options: ProcessTaskPaymentClaimOptions,
): Promise<TaskPaymentClaimProcessResult> {
  let payload: MasumiTaskPurchaseInput;
  try {
    payload = parsePurchasePayload(claim.purchasePayload);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    // Stored payload corruption cannot heal through another network retry.
    return await finalizeAmbiguousFailure(
      scope,
      claim,
      processingToken,
      reason,
      true,
      options.fence,
    );
  }

  const client = masumiClients(scope.network).payment;

  if (claim.attemptCount > 1) {
    const resolved = await client.resolveMasumiTaskPaymentPurchase(payload, {
      signal: getRequestSignal(options.abortSignal),
    });
    if (resolved.isOk()) {
      await markTaskPaymentClaimPurchased(
        scope,
        claim.id,
        resolved.value.id,
        processingToken,
        options.fence,
      );
      return { status: "purchased", purchaseId: resolved.value.id };
    }
    if (resolved.error.kind === "mismatch") {
      return await finalizePermanentFailure(
        scope,
        claim.id,
        processingToken,
        resolved.error.message,
        options.fence,
      );
    }
    if (resolved.error.kind === "ambiguous") {
      return await finalizeAmbiguousFailure(
        scope,
        claim,
        processingToken,
        resolved.error.message,
        false,
        options.fence,
      );
    }
  }

  // Preprod: the create is what buys, so the claim's fence is read once more
  // just before it, alone in its own transaction, as at the lease. A raise, an
  // unreadable control or a lost lease since then sends no create; a request
  // already sent cannot be recalled. A lookup instructs nothing: no check.
  if (options.fence) await claimWrite(scope, options.fence, async () => {});
  const created = await client.createPurchaseFromMasumiTaskPayment(payload, {
    signal: getRequestSignal(options.abortSignal),
  });
  if (created.isOk()) {
    await markTaskPaymentClaimPurchased(
      scope,
      claim.id,
      created.value.id,
      processingToken,
      options.fence,
    );
    return { status: "purchased", purchaseId: created.value.id };
  }
  if (created.error.kind === "permanent") {
    return await finalizePermanentFailure(
      scope,
      claim.id,
      processingToken,
      created.error.message,
      options.fence,
    );
  }

  const resolved = await client.resolveMasumiTaskPaymentPurchase(payload, {
    signal: getRequestSignal(options.abortSignal),
  });
  if (resolved.isOk()) {
    await markTaskPaymentClaimPurchased(
      scope,
      claim.id,
      resolved.value.id,
      processingToken,
      options.fence,
    );
    return { status: "purchased", purchaseId: resolved.value.id };
  }
  if (resolved.error.kind === "mismatch") {
    return await finalizePermanentFailure(
      scope,
      claim.id,
      processingToken,
      resolved.error.message,
      options.fence,
    );
  }
  return await finalizeAmbiguousFailure(
    scope,
    claim,
    processingToken,
    `${created.error.message}; reconciliation: ${resolved.error.message}`,
    false,
    options.fence,
  );
}

/**
 * Moves a reviewed claim back to the normal retry cadence. Cron remains the
 * single writer that performs the remote POST, preserving lease safety.
 */
export async function retryReviewedTaskPaymentClaim(
  scope: NetworkScope,
  input: ReviewedTaskPaymentClaimActionInput,
): Promise<boolean> {
  const { claimId, operatorId, reason } = input;
  const fence = await operatorFence(scope);
  const leaseExpiredAt = new Date(Date.now() - PROCESSING_LEASE_MS);
  // Mainnet: the reset, then its action row, statement by statement. Preprod:
  // both in one transaction under the fence.
  return await asOperator(fence, () =>
    claimWrite(scope, fence, async (db) => {
      const updated = await db.taskPaymentClaim.updateMany({
        where: {
          id: claimId,
          network: CLAIM_NETWORK[scope.network],
          status: TaskPaymentClaimStatus.PENDING,
          reviewRequiredAt: { not: null },
          OR: [
            { processingStartedAt: null },
            { processingStartedAt: { lt: leaseExpiredAt } },
          ],
        },
        data: {
          // Acquisition increments this to 2, forcing resolve-first before POST.
          attemptCount: 1,
          failureReason: null,
          nextAttemptAt: new Date(),
          processingStartedAt: null,
          processingToken: null,
          reviewRequiredAt: null,
        },
      });
      if (updated.count !== 1) {
        return false;
      }
      // `failureReason` above is cleared by design, so the operator decision would
      // otherwise leave no trace at all once the retry succeeds.
      await insertTaskPaymentClaimAction(db, {
        claimId,
        action: "retry",
        operatorId,
        reason,
      });
      return true;
    }),
  );
}

/**
 * Terminal operator recovery for claims whose stored payload cannot be parsed
 * or whose remote state was verified out of band. This path deliberately does
 * not inspect purchasePayload, so corrupted rows can still be compensated.
 */
export async function refundReviewedTaskPaymentClaim(
  scope: NetworkScope,
  input: ReviewedTaskPaymentClaimActionInput,
): Promise<TaskPaymentClaimProcessResult> {
  const fence = await operatorFence(scope);
  return await asOperator(fence, async () => {
    const claim = await acquireTaskPaymentClaim(
      scope,
      input.claimId,
      {
        ignoreSchedule: true,
        requireReview: true,
      },
      fence,
    );
    if (!claim) {
      return { status: "skipped" };
    }
    const processingToken = claim.processingToken;
    if (!processingToken) {
      throw new Error(`Task payment claim ${claim.id} has no processing token`);
    }

    const recorded = await recordTaskPaymentClaimAction(
      scope,
      fence,
      {
        claimId: claim.id,
        action: "refund",
        operatorId: input.operatorId,
        reason: input.reason,
      },
      processingToken,
    );
    if (!recorded) return { status: "skipped" };

    return operatorResult(
      scope,
      await finalizePermanentFailure(
        scope,
        claim.id,
        processingToken,
        `Administrator ${input.operatorId} refunded claim: ${input.reason}`,
        fence,
      ),
    );
  });
}

/**
 * Resolve-only operator recovery. Never creates a second remote purchase:
 * found purchases are attached, authoritative absence/mismatch is refunded,
 * and ambiguous lookup failures remain held for operator review.
 */
export async function resolveReviewedTaskPaymentClaim(
  scope: NetworkScope,
  input: ReviewedTaskPaymentClaimActionInput,
): Promise<TaskPaymentClaimProcessResult> {
  const fence = await operatorFence(scope);
  return await asOperator(fence, async () =>
    operatorResult(scope, await resolveUnderFence(scope, input, fence)),
  );
}

async function resolveUnderFence(
  scope: NetworkScope,
  input: ReviewedTaskPaymentClaimActionInput,
  fence: PreprodClaimFence | undefined,
): Promise<TaskPaymentClaimProcessResult> {
  const { claimId, operatorId, reason } = input;
  const entry = { claimId, action: "resolve", operatorId, reason } as const;
  const claim = await acquireTaskPaymentClaim(
    scope,
    claimId,
    {
      ignoreSchedule: true,
      requireReview: true,
      // Preprod: the same decision again, once it ended held for review, is
      // not a new one: no lease, no action row, no lookup.
      ...(fence && { unlessRepeating: entry }),
    },
    fence,
  );
  if (!claim) {
    return { status: "skipped" };
  }
  const processingToken = claim.processingToken;
  if (!processingToken) {
    throw new Error(`Task payment claim ${claim.id} has no processing token`);
  }

  // AFTER acquisition: the audit table is deliberately FK-free (see migration
  // 20260805137000), so nothing stops a row being written for an id that does
  // not exist or for a claim another worker holds. Writing only once the lease
  // is ours keeps the log to decisions that actually took effect. Still before
  // the remote call, so a crash mid-resolve leaves the intent recorded.
  const recorded = await recordTaskPaymentClaimAction(
    scope,
    fence,
    entry,
    processingToken,
  );
  if (!recorded) return { status: "skipped" };

  let payload: MasumiTaskPurchaseInput;
  try {
    payload = parsePurchasePayload(claim.purchasePayload);
  } catch (error) {
    const parseFailureReason =
      error instanceof Error ? error.message : String(error);
    return await finalizeAmbiguousFailure(
      scope,
      claim,
      processingToken,
      parseFailureReason,
      true,
      fence,
    );
  }

  // Preprod: the generation read at the start is checked once more just
  // before the lookup, alone in its own transaction, as the worker does
  // before a create. A raise or an unreadable control since the action row
  // sends no lookup; a request already sent cannot be recalled.
  if (fence) await claimWrite(scope, fence, async () => {});
  const resolved = await masumiClients(
    scope.network,
  ).payment.resolveMasumiTaskPaymentPurchase(payload, {
    signal: getRequestSignal(),
  });
  if (resolved.isOk()) {
    await markTaskPaymentClaimPurchased(
      scope,
      claim.id,
      resolved.value.id,
      processingToken,
      fence,
    );
    return { status: "purchased", purchaseId: resolved.value.id };
  }
  if (
    resolved.error.kind === "not_found" ||
    resolved.error.kind === "mismatch"
  ) {
    return await finalizePermanentFailure(
      scope,
      claim.id,
      processingToken,
      `Operator resolve confirmed ${resolved.error.kind}: ${resolved.error.message}`,
      fence,
    );
  }
  return await finalizeAmbiguousFailure(
    scope,
    claim,
    processingToken,
    resolved.error.message,
    true,
    fence,
  );
}

/**
 * Backs a claim off and flags it for review after its processing threw.
 *
 * Every backoff and every escalation to `reviewRequiredAt` is written by
 * scheduleTaskPaymentClaimRetry, which a throw skips — so without this the row
 * keeps `nextAttemptAt` in the past, sorts first on every tick, and stays
 * invisible to all three operator levers, each of which filters on
 * `reviewRequiredAt`.
 *
 * Scoped on `processingToken` like every other mutation in this file. Without
 * it, a worker whose throw was *caused by* losing its lease would clear the
 * lease of the worker that legitimately took over — and if that worker's remote
 * POST had already succeeded its `markTaskPaymentClaimPurchased` would then
 * fail, leaving a live on-chain purchase attached to a claim an operator would
 * go on to refund.
 *
 * Escalates on the FIRST throw rather than after N attempts: `attemptCount`
 * only advances through the normal path, so a row that throws every time would
 * never reach the threshold. Parking one claim for an operator is the cheaper
 * error than looping silently on a charged-but-unpaid debit.
 */
async function escalateUnprocessableTaskPaymentClaim(
  scope: NetworkScope,
  claimId: string,
  processingToken: string,
  reason: string,
  fence?: PreprodClaimFence,
  purchasePayload?: Prisma.JsonValue,
): Promise<void> {
  try {
    const escalated = await claimWrite(scope, fence, (db) =>
      db.taskPaymentClaim.updateMany({
        where: {
          id: claimId,
          status: TaskPaymentClaimStatus.PENDING,
          processingToken,
        },
        data: {
          failureReason: reason.slice(0, MAX_FAILURE_REASON_LENGTH),
          nextAttemptAt: new Date(Date.now() + RETRY_MAX_MS),
          processingStartedAt: null,
          processingToken: null,
          reviewRequiredAt: new Date(),
        },
      }),
    );
    if (escalated.count === 1) {
      Sentry.captureMessage("Task payment claim requires review", {
        level: "error",
        tags: { error_type: "task_payment_claim_review_required" },
        extra: {
          claimId,
          reason: reason.slice(0, MAX_FAILURE_REASON_LENGTH),
        },
      });
    }
  } catch (escalationError) {
    if (fence && escalationError instanceof ClaimFenceRefusal) {
      recordFenceRefusal(fence, claimId, escalationError, purchasePayload);
      return;
    }
    // Best-effort: escalation must not abort the remaining batch. It runs in
    // the cron or after the task event's response, so it is its own event.
    const log = createCoreLogger({
      operation: "task_payment_claim_escalation",
      taskPaymentClaim: { id: claimId },
    });
    log.error(
      createError({
        message: "Could not park a failing task payment claim for review",
        why: "The claim update failed",
        fix: "The claim stays pending and the next task-payment-claims sync tries it again. If this repeats, set reviewRequiredAt on the claim by hand and check the database.",
        cause: escalationError instanceof Error ? escalationError : undefined,
      }),
    );
    log.emit();
  }
}

/**
 * Backlog depth at which one cron tick can no longer keep up (each tick drains
 * at most SYNC_BATCH_SIZE). Reported so a growing queue of charged-but-unpaid
 * claims surfaces on its own instead of only through individual failures.
 */
const TASK_PAYMENT_CLAIM_BACKLOG_ALERT_THRESHOLD = SYNC_BATCH_SIZE * 5;

/** Reconciles retry-eligible PENDING rows of the scope's Network. */
export async function syncPendingTaskPaymentClaims(
  scope: NetworkScope,
  options: SyncPendingTaskPaymentClaimsOptions = {},
): Promise<{ processed: number; eligible: number; reviewRequired: number }> {
  const db = claimDb(scope);
  const now = new Date();
  const leaseExpiredAt = new Date(now.getTime() - PROCESSING_LEASE_MS);
  const eligibleWhere: Prisma.TaskPaymentClaimWhereInput = {
    network: CLAIM_NETWORK[scope.network],
    status: TaskPaymentClaimStatus.PENDING,
    reviewRequiredAt: null,
    nextAttemptAt: { lte: now },
    OR: [
      { processingStartedAt: null },
      { processingStartedAt: { lt: leaseExpiredAt } },
    ],
  };
  const [pending, eligible, reviewRequired] = await Promise.all([
    db.taskPaymentClaim.findMany({
      where: eligibleWhere,
      orderBy: [{ nextAttemptAt: "asc" }, { id: "asc" }],
      take: SYNC_BATCH_SIZE,
      select: { id: true },
    }),
    db.taskPaymentClaim.count({ where: eligibleWhere }),
    db.taskPaymentClaim.count({
      where: {
        network: CLAIM_NETWORK[scope.network],
        status: TaskPaymentClaimStatus.PENDING,
        reviewRequiredAt: { not: null },
      },
    }),
  ]);

  if (pending.length && !canProcessTaskPaymentClaims(scope)) {
    return { processed: 0, eligible, reviewRequired };
  }

  if (eligible > TASK_PAYMENT_CLAIM_BACKLOG_ALERT_THRESHOLD) {
    Sentry.captureMessage("Task payment claim backlog is growing", {
      level: "warning",
      tags: { error_type: "task_payment_claim_backlog" },
      extra: { eligible, reviewRequired, batchSize: SYNC_BATCH_SIZE },
    });
  }

  let processed = 0;
  for (const claim of pending) {
    if (options.abortSignal?.aborted || options.shouldContinue?.() === false) {
      break;
    }
    try {
      await processTaskPaymentClaim(scope, claim.id, {
        abortSignal: options.abortSignal,
        ...(options.fence && { fence: options.fence }),
      });
      processed += 1;
    } catch (error) {
      // One claim must not take the batch down with it, and it must not sit in
      // the queue forever either. Every backoff and every escalation to
      // `reviewRequiredAt` is written by scheduleTaskPaymentClaimRetry, which a
      // throw skips — so without this the row keeps `nextAttemptAt` in the past,
      // sorts first on every tick. processTaskPaymentClaim escalates it under
      // the lease token it still owns before rethrowing; this is the report.
      const log = createCoreLogger({
        operation: "task_payment_claim_sync",
        taskPaymentClaim: { id: claim.id },
      });
      log.error(
        createError({
          message: "Could not process a task payment claim",
          why: "Processing the claim threw",
          fix: "The claim was parked for review when its lease was held; otherwise the next task-payment-claims sync retries it. Read error.cause and the Sentry issue.",
          cause: error instanceof Error ? error : undefined,
        }),
      );
      log.emit();
      Sentry.captureException(error, {
        tags: { error_type: "task_payment_claim_process_failed" },
        extra: { claimId: claim.id },
      });
    }
  }
  return { processed, eligible, reviewRequired };
}
