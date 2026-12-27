import {
  NotificationKind,
  type Prisma,
  TaskPaymentClaimStatus,
  TaskSpendApprovalStatus,
  TaskStatus,
} from "@sokosumi/database";
import { convertCentsToCredits } from "@sokosumi/utils";

import { sendEmail } from "@/clients/email.client";
import { masumiClients } from "@/clients/masumi";
import { getWebAppBaseUrl } from "@/config/env";
import { COMPENSATED_SPEND_CONSUMPTIONS_SELECT } from "@/helpers/compensating-refund";
import { createNotification, resolveDelivery } from "@/helpers/notifications";
import { refund } from "@/lib/credits/refund";
import {
  type NetworkDb,
  type NetworkScope,
  networkUsesSharedSchema,
} from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { recordCoreError } from "@/lib/evlog";
import { getRedisClient } from "@/lib/redis";
import {
  extractMasumiExternalDisputeUnlockTime,
  extractMasumiUnlockTime,
} from "@/routes/v1/tasks/[id]/payments/dispute-routes";

const REMINDER_WINDOW_MS = 24 * 60 * 60 * 1_000;
const DISPUTE_SWEEP_BATCH = 50;
const DISPUTE_SWEEP_MAX_BATCHES = 50;
const DISPUTE_OUTBOX_GRACE_MS = 60_000;
const DISPUTE_STALE_RETIRE_GRACE_MS = 30 * 24 * 60 * 60 * 1_000;
const SWEEP_CURSOR_TTL_SECONDS = 24 * 60 * 60;

interface SweepKeyset {
  createdAt: Date;
  id: string;
}

export interface SweepMasumiDisputesOptions {
  shouldContinue?: () => boolean;
  abortSignal?: AbortSignal;
  batchSize?: number;
  maxBatches?: number;
}

async function loadSweepKeyset(
  redisKey: string,
): Promise<SweepKeyset | undefined> {
  const redis = getRedisClient();
  if (!redis) return undefined;
  try {
    const raw = await redis.get(redisKey);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as { createdAt?: unknown; id?: unknown };
    if (typeof parsed.createdAt !== "string" || typeof parsed.id !== "string") {
      return undefined;
    }
    const createdAt = new Date(parsed.createdAt);
    if (Number.isNaN(createdAt.getTime()) || parsed.id.length === 0) {
      return undefined;
    }
    return { createdAt, id: parsed.id };
  } catch {
    return undefined;
  }
}

async function persistSweepKeyset(
  redisKey: string,
  keyset: SweepKeyset | undefined,
  hadInitialCursor: boolean,
  reachedEnd: boolean,
): Promise<void> {
  const redis = getRedisClient();
  if (!redis) return;
  try {
    if (reachedEnd) {
      if (hadInitialCursor) {
        await redis.del(redisKey);
      }
      return;
    }
    if (keyset) {
      await redis.set(
        redisKey,
        JSON.stringify({
          createdAt: keyset.createdAt.toISOString(),
          id: keyset.id,
        }),
        "EX",
        SWEEP_CURSOR_TTL_SECONDS,
      );
    }
  } catch {
    // Cursor persistence is best-effort; never fail a sweep tick.
  }
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export interface ThirdPartySpendNoticeInput {
  recipientUserId: string | null;
  workspaceId: string;
  taskId: string;
  taskName: string;
  coworkerName: string;
  agentName: string | null;
  credits: number;
  remainingBudgetCredits: number | null;
  unlockTime: Date | null;
  rail: "masumi" | "x402";
  transactionId: string;
}

/**
 * Emits an in-app BILLING notification (main feed, not Needs you) and an email
 * gated by the user's BILLING_ATTENTION email preference whenever a
 * third-party Coworker commits a spend.
 */
export async function emitThirdPartySpendNotice(
  input: ThirdPartySpendNoticeInput,
): Promise<void> {
  if (!input.recipientUserId) return;
  try {
    const unlockIso = input.unlockTime ? input.unlockTime.toISOString() : null;
    const messageParams = {
      coworkerName: input.coworkerName,
      agentName: input.agentName ?? "Agent",
      taskName: input.taskName,
      credits: input.credits,
      remainingBudgetCredits: input.remainingBudgetCredits,
      unlockTime: unlockIso,
      rail: input.rail,
    };

    const { created } = await createNotification({
      userId: input.recipientUserId,
      kind: NotificationKind.BILLING,
      referenceId: input.taskId,
      eventId: `coworker-spend:${input.transactionId}`,
      messageKey: "Notifications.Billing.thirdPartyCoworkerSpend",
      messageParams,
      metadata: {
        taskId: input.taskId,
        workspaceId: input.workspaceId,
      },
    });
    if (!created) return;

    const delivery = await resolveDelivery({
      userId: input.recipientUserId,
      kind: NotificationKind.BILLING,
      referenceId: input.taskId,
      eventId: `coworker-spend:${input.transactionId}`,
      messageKey: "Notifications.Billing.thirdPartyCoworkerSpend",
      messageParams,
    });
    if (!delivery.email) return;

    const user = await prisma.user.findUnique({
      where: { id: input.recipientUserId },
      select: { email: true, name: true },
    });
    if (!user?.email) return;

    const taskUrl = `${getWebAppBaseUrl()}/tasks/${input.taskId}`;
    const disputeLine =
      input.rail === "masumi" && unlockIso
        ? `Masumi 7-day escrow protection is active. Dispute deadline: ${unlockIso}.`
        : "This charge settled instantly over x402.";
    const budgetLine =
      input.remainingBudgetCredits !== null
        ? `Remaining budget: ${input.remainingBudgetCredits} credits.`
        : "";

    await sendEmail({
      to: user.email,
      tag: "third-party-coworker-spend",
      subject: `${input.coworkerName} spent ${input.credits} credits on "${input.taskName}"`,
      html: `<p>Hi ${escapeHtml(user.name)},</p>
<p><strong>${escapeHtml(input.coworkerName)}</strong> spent <strong>${input.credits} credits</strong> with <strong>${escapeHtml(input.agentName ?? "an agent")}</strong> on task <strong>${escapeHtml(input.taskName)}</strong>.</p>
<p>${escapeHtml(disputeLine)} ${escapeHtml(budgetLine)}</p>
<p><a href="${escapeHtml(taskUrl)}">Review task and receipts</a></p>`,
    });
  } catch {
    // Best-effort notice: never fail a committed spend.
  }
}

function reportReleaseFailure(cause: unknown): void {
  recordCoreError(
    { operation: "task_spend_approval_expiry" },
    {
      message: "Expired spend requests were not fully released",
      why: "Expiring the requests or returning their Tasks to Ready failed",
      fix: "Check for Tasks waiting for approval without an open spend request.",
      cause,
    },
  );
}

/**
 * Reconciles DISPUTE_REQUESTED Masumi claims (auto-refunding once settled
 * on-chain) and sends a single 24h pre-expiry Masumi dispute reminder ONLY
 * when the Task Owner has not viewed the Task since the payment landed.
 */
export async function sweepMasumiDisputesAndReminders(
  scope: NetworkScope,
  now: Date = new Date(),
  options: SweepMasumiDisputesOptions = {},
): Promise<{ settledRefunds: number; remindersSent: number }> {
  const db = scope.networkDb;
  const batchSize = options.batchSize ?? DISPUTE_SWEEP_BATCH;
  const maxBatches = options.maxBatches ?? DISPUTE_SWEEP_MAX_BATCHES;
  const canContinue = () =>
    !options.abortSignal?.aborted && options.shouldContinue?.() !== false;
  let settledRefunds = 0;
  let remindersSent = 0;

  // 1. Reconcile DISPUTE_REQUESTED claims against Masumi payment service.
  // Use explicit keyset filtering on (createdAt, id) persisted in Redis across
  // ticks so mutating rows never breaks pagination and >2,500 open disputes
  // cannot starve newer claims.
  const disputeCursorKey = `coworker:dispute-sweep:${scope.network}:disputes:cursor`;
  let disputeKeyset = await loadSweepKeyset(disputeCursorKey);
  const hadInitialDisputeCursor = disputeKeyset !== undefined;
  let disputeReachedEnd = false;
  for (let batch = 0; batch < maxBatches; batch += 1) {
    if (!canContinue()) break;
    const disputedClaims = await db.taskPaymentClaim.findMany({
      where: {
        status: TaskPaymentClaimStatus.DISPUTE_REQUESTED,
        refundTransactionId: null,
        ...(disputeKeyset
          ? {
              OR: [
                { createdAt: { gt: disputeKeyset.createdAt } },
                {
                  createdAt: disputeKeyset.createdAt,
                  id: { gt: disputeKeyset.id },
                },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      include: {
        transaction: {
          select: {
            id: true,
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
      take: batchSize,
    });
    if (disputedClaims.length === 0) {
      disputeReachedEnd = true;
      break;
    }

    let stoppedMidBatch = false;
    for (const claim of disputedClaims) {
      if (!canContinue()) {
        stoppedMidBatch = true;
        break;
      }
      disputeKeyset = { createdAt: claim.createdAt, id: claim.id };
      try {
        const lookup = await masumiClients(
          scope.network,
        ).payment.getPurchaseByBlockchainIdentifier(claim.blockchainIdentifier);
        if (lookup.isErr() || !lookup.value) continue;

        const onChain = String(lookup.value.onChainState ?? "");
        const requestedAction = String(
          lookup.value.NextAction?.requestedAction ?? "",
        );
        const isRefundRequestQueued =
          requestedAction === "SetRefundRequestedRequested" ||
          requestedAction === "SetRefundRequestedInitiated";
        const unlockTime = extractMasumiUnlockTime(claim.purchasePayload);
        // Outbox self-heal: if Core crashed between durable CAS to
        // DISPUTE_REQUESTED and the external requestRefund call, submit the
        // refund while the dispute window is still open (after the 60s grace
        // window so an in-flight HTTP dispute request owns its own submit/revert).
        if (
          (onChain === "FundsLocked" || onChain === "ResultSubmitted") &&
          !isRefundRequestQueued
        ) {
          const isPastOutboxGrace =
            claim.disputeRequestedAt === null ||
            now.getTime() - claim.disputeRequestedAt.getTime() >=
              DISPUTE_OUTBOX_GRACE_MS;
          if (!isPastOutboxGrace) {
            continue;
          }
          if (unlockTime && now < unlockTime) {
            await masumiClients(scope.network).payment.requestRefund(
              claim.blockchainIdentifier,
            );
          } else {
            // Window closed without an on-chain refund request: retire out of
            // DISPUTE_REQUESTED while keeping disputeRequestedAt for audit.
            await db.taskPaymentClaim.updateMany({
              where: {
                id: claim.id,
                status: TaskPaymentClaimStatus.DISPUTE_REQUESTED,
                refundTransactionId: null,
              },
              data: {
                status: TaskPaymentClaimStatus.PURCHASED,
                disputeReminderSentAt: now,
              },
            });
          }
          continue;
        }

        const withdrawnForSeller = lookup.value.WithdrawnForSeller ?? [];
        const withdrawnForBuyer = lookup.value.WithdrawnForBuyer ?? [];
        // Refund only when funds were actually returned to the buyer:
        // RefundWithdrawn always refunds the buyer; DisputedWithdrawn can settle
        // to the seller (see coworker-task-receipt.ts), so require buyer proceeds
        // with no seller payout before restoring credits.
        const buyerRefundedOnChain =
          onChain === "RefundWithdrawn" ||
          (onChain === "DisputedWithdrawn" &&
            withdrawnForSeller.length === 0 &&
            withdrawnForBuyer.length > 0);
        if (!buyerRefundedOnChain) {
          const externalDisputeUnlockTime =
            extractMasumiExternalDisputeUnlockTime(claim.purchasePayload);
          const staleAnchorMs =
            externalDisputeUnlockTime !== null && unlockTime !== null
              ? Math.max(
                  externalDisputeUnlockTime.getTime(),
                  unlockTime.getTime(),
                )
              : (externalDisputeUnlockTime?.getTime() ??
                unlockTime?.getTime() ??
                null);
          const isStaleBeyondGrace =
            staleAnchorMs !== null &&
            now.getTime() >= staleAnchorMs + DISPUTE_STALE_RETIRE_GRACE_MS;
          const terminalNonBuyerSettlement =
            onChain === "Withdrawn" ||
            onChain === "FundsOrDatumInvalid" ||
            (onChain === "DisputedWithdrawn" &&
              (withdrawnForSeller.length > 0 ||
                withdrawnForBuyer.length === 0)) ||
            isStaleBeyondGrace;
          if (terminalNonBuyerSettlement) {
            // Seller won, datum became invalid, or claim aged past 30d grace
            // without buyer payout: retire from active dispute sweep while
            // preserving disputeRequestedAt metadata.
            await db.taskPaymentClaim.updateMany({
              where: {
                id: claim.id,
                status: TaskPaymentClaimStatus.DISPUTE_REQUESTED,
                refundTransactionId: null,
              },
              data: {
                status: TaskPaymentClaimStatus.PURCHASED,
                disputeReminderSentAt: now,
              },
            });
          }
          continue;
        }

        const runNetworkTx = <T>(
          work: (tx: Prisma.TransactionClient | NetworkDb) => Promise<T>,
        ): Promise<T> =>
          networkUsesSharedSchema()
            ? prisma.$transaction(work)
            : scope.netTransactionOnce(work, { timeout: 5_000 });

        const refundedThisClaim = await runNetworkTx(async (tx) => {
          const claimed = await tx.taskPaymentClaim.updateMany({
            where: {
              id: claim.id,
              status: TaskPaymentClaimStatus.DISPUTE_REQUESTED,
              refundTransactionId: null,
            },
            data: { status: TaskPaymentClaimStatus.REFUNDED },
          });
          if (claimed.count !== 1) {
            return false;
          }

          const refundTransactionId = await refund({
            scope,
            tx,
            charge: claim.transaction,
            referenceId: `task-payment-claim-dispute:${claim.id}`,
            record: `Task payment claim ${claim.id}`,
          });

          if (refundTransactionId) {
            await tx.taskPaymentClaim.update({
              where: { id: claim.id },
              data: { refundTransactionId },
            });
          }
          return true;
        });
        if (!refundedThisClaim) {
          continue;
        }
        settledRefunds += 1;

        if (claim.transaction.userId && claim.transaction.taskId) {
          const refundedCredits = convertCentsToCredits(
            claim.transaction.amount < 0n
              ? -claim.transaction.amount
              : claim.transaction.amount,
          );
          await createNotification({
            userId: claim.transaction.userId,
            kind: NotificationKind.BILLING,
            referenceId: claim.transaction.taskId,
            eventId: `masumi-dispute-refunded:${claim.id}`,
            messageKey: "Notifications.Billing.masumiDisputeRefunded",
            messageParams: {
              credits: refundedCredits,
            },
            metadata: {
              taskId: claim.transaction.taskId,
              workspaceId: claim.transaction.workspaceId,
            },
          }).catch(() => undefined);
        }
      } catch {
        // Keep claim in DISPUTE_REQUESTED for next cron tick.
      }
    }

    if (stoppedMidBatch) break;
    if (disputedClaims.length < batchSize) {
      disputeReachedEnd = true;
      break;
    }
  }
  await persistSweepKeyset(
    disputeCursorKey,
    disputeKeyset,
    hadInitialDisputeCursor,
    disputeReachedEnd,
  );

  // 2. Smart 24h pre-expiry Masumi dispute reminder (UX #2: ONLY if Task not viewed since payment).
  // Use explicit keyset filtering on (createdAt, id) persisted in Redis across
  // ticks and stamp expired/no-unlock claims so historical rows never starve
  // active 24h reminders even above 2,500 open claims.
  const windowCutoffMs = now.getTime() + REMINDER_WINDOW_MS;
  const reminderCursorKey = `coworker:dispute-sweep:${scope.network}:reminders:cursor`;
  let reminderKeyset = await loadSweepKeyset(reminderCursorKey);
  const hadInitialReminderCursor = reminderKeyset !== undefined;
  let reminderReachedEnd = false;
  for (let batch = 0; batch < maxBatches; batch += 1) {
    if (!canContinue()) break;
    const openClaims = await db.taskPaymentClaim.findMany({
      where: {
        status: TaskPaymentClaimStatus.PURCHASED,
        disputeReminderSentAt: null,
        taskEventId: { not: null },
        ...(reminderKeyset
          ? {
              OR: [
                { createdAt: { gt: reminderKeyset.createdAt } },
                {
                  createdAt: reminderKeyset.createdAt,
                  id: { gt: reminderKeyset.id },
                },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      include: {
        agent: { select: { name: true } },
        transaction: { select: { amount: true } },
      },
      take: batchSize,
    });
    if (openClaims.length === 0) {
      reminderReachedEnd = true;
      break;
    }

    let stoppedMidBatch = false;
    for (const claim of openClaims) {
      if (!canContinue()) {
        stoppedMidBatch = true;
        break;
      }
      reminderKeyset = { createdAt: claim.createdAt, id: claim.id };
      const unlockTime = extractMasumiUnlockTime(claim.purchasePayload);
      if (!unlockTime || unlockTime.getTime() <= now.getTime()) {
        await db.taskPaymentClaim.updateMany({
          where: { id: claim.id, disputeReminderSentAt: null },
          data: { disputeReminderSentAt: now },
        });
        continue;
      }
      if (unlockTime.getTime() > windowCutoffMs) continue;
      if (!claim.taskEventId) continue;

      const event = await prisma.taskEvent.findUnique({
        where: { id: claim.taskEventId },
        select: {
          task: {
            select: {
              id: true,
              name: true,
              ownerId: true,
              workspaceId: true,
              ownerLastViewedAt: true,
              assignee: { select: { name: true } },
            },
          },
        },
      });
      const task = event?.task;
      if (!task?.ownerId) continue;

      // Suppress reminder if the Task Owner already viewed the Task after this payment landed.
      if (task.ownerLastViewedAt && task.ownerLastViewedAt >= claim.createdAt) {
        await db.taskPaymentClaim.update({
          where: { id: claim.id },
          data: { disputeReminderSentAt: now },
        });
        continue;
      }

      const credits = convertCentsToCredits(
        claim.transaction.amount < 0n
          ? -claim.transaction.amount
          : claim.transaction.amount,
      );
      const coworkerName = task.assignee?.name ?? "Coworker";
      const messageParams = {
        taskName: task.name,
        coworkerName,
        agentName: claim.agent?.name ?? "Agent",
        credits,
        unlockTime: unlockTime.toISOString(),
      };

      const { created } = await createNotification({
        userId: task.ownerId,
        kind: NotificationKind.BILLING,
        referenceId: task.id,
        eventId: `masumi-dispute-reminder:${claim.id}`,
        messageKey: "Notifications.Billing.masumiDisputeWindowExpiring",
        messageParams,
        metadata: {
          taskId: task.id,
          workspaceId: task.workspaceId,
        },
      });

      await db.taskPaymentClaim.update({
        where: { id: claim.id },
        data: { disputeReminderSentAt: now },
      });

      if (created) {
        remindersSent += 1;
        const user = await prisma.user.findUnique({
          where: { id: task.ownerId },
          select: { email: true, name: true },
        });
        if (user?.email) {
          const taskUrl = `${getWebAppBaseUrl()}/tasks/${task.id}`;
          await sendEmail({
            to: user.email,
            tag: "masumi-dispute-reminder",
            subject: `24h left to review ${credits} credits spent on "${task.name}"`,
            html: `<p>Hi ${escapeHtml(user.name)},</p>
<p>You haven't reviewed task <strong>${escapeHtml(task.name)}</strong> since <strong>${escapeHtml(coworkerName)}</strong> spent <strong>${credits} credits</strong>. Your 7-day Masumi escrow dispute window closes at <strong>${escapeHtml(unlockTime.toISOString())}</strong>.</p>
<p><a href="${escapeHtml(taskUrl)}">Review task or request a dispute</a></p>`,
          }).catch(() => undefined);
        }
      }
    }

    if (stoppedMidBatch) break;
    if (openClaims.length < batchSize) {
      reminderReachedEnd = true;
      break;
    }
  }
  await persistSweepKeyset(
    reminderCursorKey,
    reminderKeyset,
    hadInitialReminderCursor,
    reminderReachedEnd,
  );

  // 3. Expire stale PENDING spend approvals and release stranded APPROVAL_REQUIRED tasks.
  if ("taskSpendApproval" in prisma && prisma.taskSpendApproval) {
    const staleApprovals = await prisma.taskSpendApproval
      .findMany({
        where: {
          status: TaskSpendApprovalStatus.PENDING,
          expiresAt: { lte: now },
        },
        select: { id: true, taskId: true },
        take: 200,
      })
      .catch((error: unknown) => {
        reportReleaseFailure(error);
        return [];
      });
    if (staleApprovals.length > 0) {
      const staleIds = staleApprovals.map((row) => row.id);
      const staleTaskIds = [
        ...new Set(staleApprovals.map((row) => row.taskId)),
      ];
      await prisma.taskSpendApproval
        .updateMany({
          where: {
            id: { in: staleIds },
            status: TaskSpendApprovalStatus.PENDING,
            expiresAt: { lte: now },
          },
          data: { status: TaskSpendApprovalStatus.EXPIRED },
        })
        .catch(reportReleaseFailure);
      await prisma.task
        .updateMany({
          where: {
            id: { in: staleTaskIds },
            status: TaskStatus.APPROVAL_REQUIRED,
            spendApprovals: {
              none: {
                status: TaskSpendApprovalStatus.PENDING,
                expiresAt: { gt: now },
              },
            },
          },
          data: { status: TaskStatus.READY },
        })
        .catch(reportReleaseFailure);
    }
  }

  return { settledRefunds, remindersSent };
}
