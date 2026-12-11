import * as Sentry from "@sentry/node";
import { JobType } from "@sokosumi/database";
import type { X402OutboundAttempt } from "@sokosumi/masumi";

import { masumiClients } from "@/clients/masumi";
import type { NetworkScope } from "@/lib/db/network-scope";
import { refundJob } from "@/services/job-refund";
import { JOB_SYNC_TRANSACTION_OPTIONS } from "@/services/job-sync-state.service";

/**
 * Refunds the debit of each X402 Job whose signed payment the seller never
 * settled.
 *
 * The node resolves an outbound payment once its authorization has expired,
 * from the chain at a finalized block: `Failed` means the nonce was never
 * used. That verdict is final, and it is the only one that moves credits, so
 * the sync lists `Failed` outbound payments only. A Job whose payment settled
 * stays a candidate until it leaves the lookback window; nothing changes for it.
 * The node lists newest first, so one pass pages back to the oldest open Job.
 * x402 payments exist on Mainnet only.
 */

/**
 * Jobs older than this are not looked up again, which bounds each pass. An
 * authorization lives at most 24 hours, so a verdict exists well before.
 */
export const X402_SETTLEMENT_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;
/** A Job younger than this cannot have a verdict yet: its authorization is still live. */
export const X402_SETTLEMENT_MIN_AGE_MS = 10 * 60 * 1000;
export const X402_SETTLEMENT_PAGE_SIZE = 100;
/** Pages read per run; the rest waits for the next run. */
export const X402_SETTLEMENT_MAX_PAGES = 20;
/**
 * The node creates its attempt before Core creates the Job. Paging stops only
 * this far before the oldest open Job, to cover that gap and clock skew.
 */
const CREATED_AT_SLACK_MS = 10 * 60 * 1000;
const NODE_REQUEST_TIMEOUT_MS = 10_000;

type ListFailedAttempts = (input: {
  take: number;
  cursorId?: string;
}) => Promise<
  { ok: true; attempts: X402OutboundAttempt[] } | { ok: false; error: string }
>;

export interface X402SettlementSyncOptions {
  scope: NetworkScope;
  shouldContinue: () => boolean;
  now?: Date;
  /** The node's `Failed` outbound payments, newest first. Overridable for tests. */
  listFailedAttempts?: ListFailedAttempts;
}

export interface X402SettlementSyncResult {
  open: number;
  refunded: number;
  /** Jobs whose refund threw; the next run tries them again. */
  failed: number;
  pages: number;
  /** Why the pass ended before it reached the oldest open Job; null if it did. */
  stopped: "node_error" | "page_cap" | "deadline" | null;
}

const listFromNode: ListFailedAttempts = async (input) => {
  const result = await masumiClients(
    "mainnet",
  ).payment.listX402OutboundAttempts(
    { ...input, status: "Failed" },
    { signal: AbortSignal.timeout(NODE_REQUEST_TIMEOUT_MS) },
  );
  return result.isOk()
    ? { ok: true as const, attempts: result.value }
    : { ok: false as const, error: result.error };
};

interface OpenJob {
  id: string;
  x402SettlementTxHash: string | null;
}

export async function syncX402JobSettlements(
  options: X402SettlementSyncOptions,
): Promise<X402SettlementSyncResult> {
  const { scope } = options;
  const now = options.now ?? new Date();
  const listFailedAttempts = options.listFailedAttempts ?? listFromNode;
  const result: X402SettlementSyncResult = {
    open: 0,
    refunded: 0,
    failed: 0,
    pages: 0,
    stopped: null,
  };

  const open = await scope.networkDb.job.findMany({
    where: {
      jobType: JobType.X402,
      x402AttemptId: { not: null },
      x402UnsettledAt: null,
      createdAt: {
        gte: new Date(now.getTime() - X402_SETTLEMENT_LOOKBACK_MS),
        lte: new Date(now.getTime() - X402_SETTLEMENT_MIN_AGE_MS),
      },
    },
    select: {
      id: true,
      x402AttemptId: true,
      x402SettlementTxHash: true,
      createdAt: true,
    },
  });
  result.open = open.length;
  if (open.length === 0) return result;

  const jobByAttempt = new Map<string, OpenJob>(
    open.flatMap((job) =>
      job.x402AttemptId === null ? [] : [[job.x402AttemptId, job] as const],
    ),
  );
  const oldest = open.reduce(
    (min, job) => Math.min(min, job.createdAt.getTime()),
    Number.POSITIVE_INFINITY,
  );
  const stopBefore = oldest - CREATED_AT_SLACK_MS;

  let cursorId: string | undefined;
  for (;;) {
    if (!options.shouldContinue()) {
      result.stopped = "deadline";
      break;
    }
    if (result.pages >= X402_SETTLEMENT_MAX_PAGES) {
      result.stopped = "page_cap";
      break;
    }
    const page = await listFailedAttempts({
      take: X402_SETTLEMENT_PAGE_SIZE,
      ...(cursorId !== undefined ? { cursorId } : {}),
    });
    if (!page.ok) {
      result.stopped = "node_error";
      break;
    }
    result.pages += 1;
    for (const attempt of page.attempts) {
      // A page holds `Failed` attempts only; check it anyway, since a wrong
      // status here would refund a paid Job.
      if (attempt.status !== "Failed") continue;
      const job = jobByAttempt.get(attempt.id);
      if (job === undefined) continue;
      // One failing Job must not starve the older ones behind it.
      try {
        if (await markUnsettledAndRefund(scope, job, now)) result.refunded += 1;
      } catch (error) {
        result.failed += 1;
        Sentry.captureException(error, {
          tags: { error_type: "x402_job_unsettled_refund_failed" },
          extra: { jobId: job.id },
        });
      }
    }
    const last = page.attempts.at(-1);
    if (
      last === undefined ||
      page.attempts.length < X402_SETTLEMENT_PAGE_SIZE ||
      last.createdAt.getTime() < stopBefore
    ) {
      break;
    }
    cursorId = last.id;
  }
  return result;
}

/**
 * Records the node's `Failed` verdict and refunds the Job's debit, in one
 * transaction. The `x402UnsettledAt: null` claim lets one run refund, and
 * `refundJob` is idempotent on the Job's refund transaction besides.
 */
async function markUnsettledAndRefund(
  scope: NetworkScope,
  job: OpenJob,
  now: Date,
): Promise<boolean> {
  const refunded = await scope.netTransactionOnce(async (tx) => {
    const { count } = await tx.job.updateMany({
      where: { id: job.id, x402UnsettledAt: null },
      data: { x402UnsettledAt: now },
    });
    if (count !== 1) return false;
    await refundJob(scope, job.id, tx);
    return true;
  }, JOB_SYNC_TRANSACTION_OPTIONS);
  if (refunded && job.x402SettlementTxHash !== null) {
    // The seller said it settled, the node says it never did. The refund
    // stands (a seller can send any hash), but a wrong node verdict is the one
    // way this sync loses money, so someone checks the hash on chain.
    Sentry.captureMessage(
      "x402 Job refunded although the seller reported a settlement",
      {
        level: "warning",
        tags: { error_type: "x402_job_unsettled_with_seller_tx_hash" },
        extra: { jobId: job.id, sellerTxHash: job.x402SettlementTxHash },
      },
    );
  }
  return refunded;
}
